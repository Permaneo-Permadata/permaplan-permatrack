import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { SignJWT, exportJWK, generateKeyPair, createLocalJWKSet } from "jose";
import { createBffServer } from "./server.js";
import type { BffConfig } from "./config.js";
import type { BffDataPorts, SolicitacaoAcessoRow } from "./supabase-ports.js";

async function startTestServer(
  ports: BffDataPorts,
  jwksPortalOverride: ReturnType<typeof createLocalJWKSet>,
  jwksGoogleUrl: string
) {
  const config: BffConfig = {
    port: 0,
    basePath: "/perma-plan",
    publicOrigin: "https://permahub.com.br/perma-plan",
    portalUrl: "https://permahub.com.br",
    portalIssuer: "https://permahub.com.br",
    apiUpstreamUrl: "http://127.0.0.1:18080",
    staticDir: process.cwd(),
    supabaseUrl: "",
    supabaseServiceRoleKey: "",
    jwksGoogle: jwksGoogleUrl,
    issuerGoogle: "https://accounts.google.com",
  };
  const server = createBffServer({ config, ports, jwksPortalOverride });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address() as AddressInfo;
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

test("SSO handshake + replay + não provisionado + descoberta + solicitação de acesso", async () => {
  const portalKeys = await generateKeyPair("ES256");
  const portalPub = await exportJWK(portalKeys.publicKey);
  portalPub.kid = "portal-key-1";
  portalPub.alg = "ES256";
  const jwksPortal = createLocalJWKSet({ keys: [portalPub] });

  const googleKeys = await generateKeyPair("RS256");
  const googlePub = await exportJWK(googleKeys.publicKey);
  googlePub.kid = "google-key-1";
  googlePub.alg = "RS256";
  const googleJwksServer = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ keys: [googlePub] }));
  });
  await new Promise<void>((resolve) => googleJwksServer.listen(0, "127.0.0.1", () => resolve()));
  const googleAddr = googleJwksServer.address() as AddressInfo;
  const jwksGoogleUrl = `http://127.0.0.1:${googleAddr.port}/certs`;

  const consumedJtis = new Set<string>();
  const auditEvents: Array<{ desfecho: string; jti?: string; tid?: string; email?: string }> = [];
  const users = new Map<string, { role: string; active: boolean }>([
    ["yuri.nogueira@grupopermaneo.com.br", { role: "edit", active: true }],
  ]);
  const solicitacoes = new Map<string, SolicitacaoAcessoRow>();

  const ports: BffDataPorts = {
    async consumirJti(jti) {
      if (consumedJtis.has(jti)) return false;
      consumedJtis.add(jti);
      return true;
    },
    async verificarProvisionamento(email) {
      const u = users.get(email.toLowerCase());
      return Boolean(u?.active);
    },
    async criarSessao() {
      return "pms_test_session_token_123";
    },
    async registrarAuditoria(desfecho, jti, ctx) {
      auditEvents.push({ desfecho, jti, tid: ctx?.tid, email: ctx?.email });
    },
    async obterAcesso(email) {
      const u = users.get(email.toLowerCase());
      if (!u) return { acesso: false, existe: false };
      return u.active
        ? { acesso: true, existe: true, perfil: u.role }
        : { acesso: false, existe: true };
    },
    async listarPerfisEAprovadores() {
      return {
        perfis: [{ id: "edit", nome: "Colaborador", descricao: "Edita" }],
        aprovadores: [{ nome: "Vinicius Pinheiro", email: "vinicius.pinheiro@grupopermaneo.com.br" }],
      };
    },
    async buscarSolicitacao({ solicitacaoId }) {
      return solicitacaoId ? solicitacoes.get(solicitacaoId) ?? null : null;
    },
    async solicitarAcesso({ email, nome, justificativa }) {
      const id = "11111111-1111-4111-8111-111111111111";
      solicitacoes.set(id, {
        id,
        email: email.toLowerCase(),
        nome: nome || email,
        justificativa: justificativa || "",
        status: "pendente",
        perfil_aprovado: null,
        decidido_por_email: null,
        motivo_recusa: "",
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });
      return {
        ok: true,
        solicitacaoId: id,
        aprovadores: [{ nome: "Vinicius Pinheiro", email: "vinicius.pinheiro@grupopermaneo.com.br" }],
        mensagem: "Solicitado",
      };
    },
    async aprovarAcesso({ solicitacaoId, email, perfil }) {
      const sol = solicitacaoId ? solicitacoes.get(solicitacaoId) : undefined;
      if (sol && sol.status !== "pendente") throw new Error("já foi analisada");
      const targetEmail = (email || sol?.email || "").toLowerCase();
      users.set(targetEmail, { role: perfil, active: true });
      if (sol) sol.status = "aprovada";
      return { ok: true, solicitacaoId, email: targetEmail, perfil, mensagem: "Aprovado" };
    },
    async recusarAcesso({ solicitacaoId }) {
      const sol = solicitacoes.get(solicitacaoId);
      if (!sol) throw new Error("não encontrada");
      sol.status = "recusada";
      return { ok: true, solicitacaoId, mensagem: "Recusado" };
    },
  };

  const { server, baseUrl } = await startTestServer(ports, jwksPortal, jwksGoogleUrl);

  try {
    const validTid = "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4";
    const ticket = await new SignJWT({
      email: "yuri.nogueira@grupopermaneo.com.br",
      tid: validTid,
    })
      .setProtectedHeader({ alg: "ES256", kid: "portal-key-1" })
      .setIssuer("https://permahub.com.br")
      .setAudience("https://permahub.com.br/perma-plan")
      .setJti("22222222-2222-4222-8222-222222222222")
      .setIssuedAt()
      .setExpirationTime("60s")
      .sign(portalKeys.privateKey);

    // 1. Handshake aceito -> 302 + cookie + audit com tid
    const resOk = await fetch(`${baseUrl}/perma-plan/auth/sso?ticket=${encodeURIComponent(ticket)}`, {
      redirect: "manual",
    });
    assert.equal(resOk.status, 302);
    assert.equal(resOk.headers.get("location"), "https://permahub.com.br/perma-plan/");
    assert.match(resOk.headers.get("set-cookie") || "", /permaplan_session=pms_test_session_token_123/);
    assert.equal(auditEvents[0]?.desfecho, "aceito");
    assert.equal(auditEvents[0]?.tid, validTid);

    // 2. Replay do mesmo ticket -> 401 + audit rejeitado_replay
    const resReplay = await fetch(`${baseUrl}/perma-plan/auth/sso?ticket=${encodeURIComponent(ticket)}`, {
      redirect: "manual",
    });
    assert.equal(resReplay.status, 401);
    assert.equal(auditEvents[1]?.desfecho, "rejeitado_replay");

    // 3. Não provisionado -> 403 + audit rejeitado_nao_provisionado
    const ticketNaoProv = await new SignJWT({
      email: "novo@grupopermaneo.com.br",
      tid: validTid,
    })
      .setProtectedHeader({ alg: "ES256", kid: "portal-key-1" })
      .setIssuer("https://permahub.com.br")
      .setAudience("https://permahub.com.br/perma-plan")
      .setJti("33333333-3333-4333-8333-333333333333")
      .setIssuedAt()
      .setExpirationTime("60s")
      .sign(portalKeys.privateKey);

    const res403 = await fetch(`${baseUrl}/perma-plan/auth/sso?ticket=${encodeURIComponent(ticketNaoProv)}`, {
      redirect: "manual",
    });
    assert.equal(res403.status, 403);
    assert.equal(auditEvents[2]?.desfecho, "rejeitado_nao_provisionado");

    // 4. Descoberta /api/sso/acesso + Solicitação /api/sso/acessos com ID Token Google
    const idToken = await new SignJWT({ email: "portal-sa@backoffice-permahub.iam.gserviceaccount.com" })
      .setProtectedHeader({ alg: "RS256", kid: "google-key-1" })
      .setIssuer("https://accounts.google.com")
      .setAudience("https://permahub.com.br/perma-plan")
      .setIssuedAt()
      .setExpirationTime("60s")
      .sign(googleKeys.privateKey);

    const resAcesso = await fetch(`${baseUrl}/perma-plan/api/sso/acesso`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${idToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ email: "yuri.nogueira@grupopermaneo.com.br" }),
    });
    assert.equal(resAcesso.status, 200);
    const bodyAcesso = (await resAcesso.json()) as { acesso: boolean; perfil: string };
    assert.equal(bodyAcesso.acesso, true);
    assert.equal(bodyAcesso.perfil, "edit");

    // 5. Solicitar e aprovar acesso em /api/sso/acessos
    const resSol = await fetch(`${baseUrl}/perma-plan/api/sso/acessos`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${idToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        acao: "solicitar",
        email: "novo@grupopermaneo.com.br",
        nome: "Novo Colaborador",
        justificativa: "Preciso acessar PDTI",
      }),
    });
    assert.equal(resSol.status, 200);
    const bodySol = (await resSol.json()) as { solicitacaoId: string };
    assert.ok(bodySol.solicitacaoId);

    const resApr = await fetch(`${baseUrl}/perma-plan/api/sso/acessos`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${idToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        acao: "aprovar",
        solicitacaoId: bodySol.solicitacaoId,
        perfil: "edit",
        aprovadoPorEmail: "vinicius.pinheiro@grupopermaneo.com.br",
      }),
    });
    assert.equal(resApr.status, 200);
    assert.equal(users.get("novo@grupopermaneo.com.br")?.active, true);
  } finally {
    server.close();
    googleJwksServer.close();
  }
});
