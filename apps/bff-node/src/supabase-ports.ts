import crypto from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { ContextoAuditoria, DesfechoAuditavel, RespostaAcesso } from "@permaneo-backoffice/sso-sdk";
import { logJson } from "./tracing.js";

export interface UserRow {
  id: string;
  name: string;
  email: string;
  initials: string;
  area: string;
  role: string;
  active: boolean;
  avatar_url?: string;
}

export interface SolicitacaoAcessoRow {
  id: string;
  email: string;
  nome: string;
  justificativa: string;
  status: "pendente" | "aprovada" | "recusada";
  perfil_aprovado: string | null;
  decidido_por_email: string | null;
  motivo_recusa: string;
  created_at: string;
  updated_at: string;
}

export interface BffDataPorts {
  consumirJti(jti: string, expiraEm?: Date): Promise<boolean>;
  verificarProvisionamento(email: string): Promise<boolean>;
  criarSessao(email: string): Promise<string>;
  registrarAuditoria(
    desfecho: DesfechoAuditavel,
    jti: string | undefined,
    contexto?: ContextoAuditoria
  ): Promise<void>;
  obterAcesso(email: string): Promise<RespostaAcesso>;
  listarPerfisEAprovadores(): Promise<{
    perfis: Array<{ id: string; nome: string; descricao: string }>;
    aprovadores: Array<{ nome: string; email: string }>;
  }>;
  buscarSolicitacao(filtro: {
    solicitacaoId?: string | null;
    email?: string | null;
  }): Promise<SolicitacaoAcessoRow | null>;
  solicitarAcesso(params: {
    email: string;
    nome?: string;
    justificativa?: string;
  }): Promise<{
    ok: true;
    solicitacaoId?: string;
    jaAtivo?: boolean;
    idempotente?: boolean;
    aprovadores: Array<{ nome: string; email: string }>;
    mensagem: string;
  }>;
  aprovarAcesso(params: {
    solicitacaoId?: string;
    email?: string;
    nome?: string;
    perfil: string;
    aprovadoPorEmail?: string;
  }): Promise<{
    ok: true;
    solicitacaoId?: string;
    email: string;
    perfil: string;
    mensagem: string;
  }>;
  recusarAcesso(params: {
    solicitacaoId: string;
    motivoRecusa?: string;
    recusadoPorEmail?: string;
  }): Promise<{
    ok: true;
    solicitacaoId: string;
    mensagem: string;
  }>;
}

export const PERFIS_PERMAPLAN = [
  { id: "viewer", nome: "Visualizador", descricao: "Consulta quadros, Gantt e relatórios nos espaços liberados." },
  { id: "edit", nome: "Colaborador", descricao: "Cria e atualiza cards, comentários e apontamentos PermaTrack." },
  { id: "manager", nome: "Gestor", descricao: "Gerencia espaços, aprova horas PermaTrack e acompanha SLAs." },
  { id: "admin", nome: "Administrador", descricao: "Acesso administrativo global (Main Admin) a usuários e espaços." },
];

const ROLES_VALIDAS = new Set(["viewer", "edit", "manager", "admin"]);

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function buildInitials(name: string, email: string): string {
  const source = name.trim() || email.split("@")[0] || "US";
  const parts = source.split(/[\s._-]+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
}

function generateSessionToken(): string {
  return `pms_${crypto.randomBytes(32).toString("hex")}`;
}

export function createSupabasePorts(
  supabaseUrl: string,
  supabaseServiceRoleKey: string
): BffDataPorts {
  const supabase: SupabaseClient = createClient(supabaseUrl, supabaseServiceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });

  async function findUserByEmail(email: string): Promise<UserRow | null> {
    const clean = normalizeEmail(email);
    const { data, error } = await supabase
      .from("users")
      .select("id, name, email, initials, area, role, active, avatar_url")
      .eq("email", clean)
      .maybeSingle();

    if (error) {
      throw new Error(`Erro ao consultar usuário: ${error.message}`);
    }
    return (data as UserRow | null) ?? null;
  }

  async function listarPerfisEAprovadores() {
    const { data, error } = await supabase
      .from("users")
      .select("name, email, role")
      .eq("active", true)
      .in("role", ["admin", "manager"])
      .order("role", { ascending: true });

    if (error) {
      throw new Error(`Erro ao listar aprovadores: ${error.message}`);
    }

    const aprovadores = (data ?? []).map((u) => ({
      nome: String(u.name || u.email),
      email: String(u.email),
    }));

    return { perfis: PERFIS_PERMAPLAN, aprovadores };
  }

  return {
    async consumirJti(jti: string, expiraEm?: Date): Promise<boolean> {
      const { data, error } = await supabase.rpc("consumir_jti", {
        p_jti: jti,
        p_expira_em: expiraEm ? expiraEm.toISOString() : null,
      });
      if (error) {
        throw new Error(`Falha ao consumir jti no replay-guard: ${error.message}`);
      }
      return Number(data) > 0;
    },

    async verificarProvisionamento(email: string): Promise<boolean> {
      const user = await findUserByEmail(email);
      return Boolean(user && user.active);
    },

    async criarSessao(email: string): Promise<string> {
      const user = await findUserByEmail(email);
      if (!user || !user.active) {
        throw new Error("Usuário não provisionado ou inativo");
      }
      const token = generateSessionToken();
      const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

      const { error } = await supabase.from("sessions").insert({
        token,
        user_id: user.id,
        expires_at: expiresAt,
      });

      if (error) {
        throw new Error(`Falha ao criar sessão no banco: ${error.message}`);
      }
      return token;
    },

    async registrarAuditoria(
      desfecho: DesfechoAuditavel,
      jti: string | undefined,
      contexto?: ContextoAuditoria
    ): Promise<void> {
      logJson(
        desfecho === "aceito" ? "INFO" : "WARNING",
        `SSO handshake: ${desfecho}`,
        {
          componente: "sso-handshake",
          desfecho,
          jti: jti ?? null,
          email: contexto?.email ?? null,
          codigo_erro: contexto?.codigoErro ?? null,
        },
        contexto?.tid
      );

      const { error } = await supabase.rpc("registrar_sso_login", {
        p_jti: jti ?? null,
        p_desfecho: desfecho,
        p_email: contexto?.email ?? null,
        p_tid: contexto?.tid ?? null,
        p_codigo_erro: contexto?.codigoErro ?? null,
      });
      if (error) {
        logJson(
          "WARNING",
          "Falha ao gravar registrar_sso_login no audit_log",
          { erro: error.message, desfecho },
          contexto?.tid
        );
      }
    },

    async obterAcesso(email: string): Promise<RespostaAcesso> {
      const user = await findUserByEmail(email);
      if (!user) {
        return { acesso: false, existe: false };
      }
      if (!user.active) {
        return { acesso: false, existe: true };
      }
      return { acesso: true, existe: true, perfil: user.role };
    },

    listarPerfisEAprovadores,

    async buscarSolicitacao({ solicitacaoId, email }) {
      if (solicitacaoId) {
        const { data } = await supabase
          .from("solicitacoes_acesso")
          .select("*")
          .eq("id", solicitacaoId)
          .maybeSingle();
        return (data as SolicitacaoAcessoRow | null) ?? null;
      }
      if (email) {
        const clean = normalizeEmail(email);
        const { data } = await supabase
          .from("solicitacoes_acesso")
          .select("*")
          .eq("email", clean)
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle();
        return (data as SolicitacaoAcessoRow | null) ?? null;
      }
      return null;
    },

    async solicitarAcesso({ email, nome, justificativa }) {
      const cleanEmail = normalizeEmail(email);
      const { aprovadores } = await listarPerfisEAprovadores();

      const existingUser = await findUserByEmail(cleanEmail);
      if (existingUser && existingUser.active) {
        return {
          ok: true,
          jaAtivo: true,
          aprovadores,
          mensagem: "Usuário já possui acesso ativo ao PermaPlan.",
        };
      }

      const { data: pendente } = await supabase
        .from("solicitacoes_acesso")
        .select("id")
        .eq("email", cleanEmail)
        .eq("status", "pendente")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (pendente?.id) {
        return {
          ok: true,
          solicitacaoId: String(pendente.id),
          idempotente: true,
          aprovadores,
          mensagem: "Já existe uma solicitação pendente para este e-mail.",
        };
      }

      const { data: created, error } = await supabase
        .from("solicitacoes_acesso")
        .insert({
          email: cleanEmail,
          nome: (nome || cleanEmail.split("@")[0]).trim(),
          justificativa: (justificativa || "").trim(),
          status: "pendente",
        })
        .select("id")
        .single();

      if (error) {
        throw new Error(`Falha ao registrar solicitação: ${error.message}`);
      }

      return {
        ok: true,
        solicitacaoId: String(created.id),
        aprovadores,
        mensagem: "Solicitação de acesso registrada com sucesso.",
      };
    },

    async aprovarAcesso({ solicitacaoId, email, nome, perfil, aprovadoPorEmail }) {
      const role = perfil.trim().toLowerCase();
      if (!ROLES_VALIDAS.has(role)) {
        throw new Error(`Perfil inválido '${perfil}'. Use viewer, edit, manager ou admin.`);
      }

      let targetEmail = email ? normalizeEmail(email) : "";
      let targetName = (nome || "").trim();

      if (solicitacaoId) {
        const { data: sol, error: solErr } = await supabase
          .from("solicitacoes_acesso")
          .select("*")
          .eq("id", solicitacaoId)
          .maybeSingle();

        if (solErr || !sol) {
          throw new Error("Solicitação de acesso não encontrada.");
        }
        if (sol.status !== "pendente") {
          throw new Error("Esta solicitação já foi analisada anteriormente.");
        }
        targetEmail = targetEmail || normalizeEmail(String(sol.email));
        targetName = targetName || String(sol.nome || "");
      }

      if (!targetEmail) {
        throw new Error("E-mail do colaborador é obrigatório para aprovar acesso.");
      }

      const existing = await findUserByEmail(targetEmail);
      const now = new Date().toISOString();

      if (existing) {
        const { error: updErr } = await supabase
          .from("users")
          .update({ active: true, role, updated_at: now })
          .eq("id", existing.id);
        if (updErr) {
          throw new Error(`Falha ao atualizar usuário: ${updErr.message}`);
        }
      } else {
        const newId = `usr_${crypto.randomBytes(6).toString("hex")}`;
        const displayName = targetName || targetEmail.split("@")[0];
        const { error: insErr } = await supabase.from("users").insert({
          id: newId,
          name: displayName,
          email: targetEmail,
          initials: buildInitials(displayName, targetEmail),
          area: "Geral",
          role,
          active: true,
          password_hash: "",
          avatar_url: "",
        });
        if (insErr) {
          throw new Error(`Falha ao provisionar usuário: ${insErr.message}`);
        }
      }

      if (solicitacaoId) {
        await supabase
          .from("solicitacoes_acesso")
          .update({
            status: "aprovada",
            perfil_aprovado: role,
            decidido_por_email: aprovadoPorEmail ? normalizeEmail(aprovadoPorEmail) : null,
            updated_at: now,
          })
          .eq("id", solicitacaoId);
      }

      return {
        ok: true,
        solicitacaoId,
        email: targetEmail,
        perfil: role,
        mensagem: `Acesso liberado para ${targetEmail} com perfil '${role}'.`,
      };
    },

    async recusarAcesso({ solicitacaoId, motivoRecusa, recusadoPorEmail }) {
      const { data: sol, error: solErr } = await supabase
        .from("solicitacoes_acesso")
        .select("*")
        .eq("id", solicitacaoId)
        .maybeSingle();

      if (solErr || !sol) {
        throw new Error("Solicitação de acesso não encontrada.");
      }
      if (sol.status !== "pendente") {
        throw new Error("Esta solicitação já foi analisada anteriormente.");
      }

      const { error: updErr } = await supabase
        .from("solicitacoes_acesso")
        .update({
          status: "recusada",
          motivo_recusa: (motivoRecusa || "").trim(),
          decidido_por_email: recusadoPorEmail ? normalizeEmail(recusadoPorEmail) : null,
          updated_at: new Date().toISOString(),
        })
        .eq("id", solicitacaoId);

      if (updErr) {
        throw new Error(`Falha ao recusar solicitação: ${updErr.message}`);
      }

      return {
        ok: true,
        solicitacaoId,
        mensagem: "Solicitação de acesso recusada.",
      };
    },
  };
}
