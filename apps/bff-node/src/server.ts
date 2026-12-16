import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { createRemoteJWKSet, type JWK, type JWTVerifyGetKey } from "jose";
import { executarAcesso, executarHandshake } from "@permaneo-backoffice/sso-sdk";
import type { BffConfig } from "./config.js";
import { getCloudRunIdToken } from "./gcp-auth.js";
import type { BffDataPorts } from "./supabase-ports.js";
import { logJson } from "./tracing.js";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
};

function applySecurityHeaders(res: http.ServerResponse): void {
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
}

function sendJson(
  res: http.ServerResponse,
  status: number,
  body: unknown
): void {
  applySecurityHeaders(res);
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store",
  });
  res.end(payload);
}

async function readJsonBody(
  req: http.IncomingMessage,
  maxBytes = 1024 * 256
): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new Error("Payload excede o tamanho máximo permitido.");
    }
    chunks.push(buf);
  }
  if (chunks.length === 0) return {};
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function extractBearer(req: http.IncomingMessage): string {
  const auth = req.headers.authorization || "";
  return auth.startsWith("Bearer ") ? auth.slice("Bearer ".length).trim() : "";
}

export interface CreateBffServerOptions {
  config: BffConfig;
  ports: BffDataPorts | null;
  jwksPortalOverride?: JWTVerifyGetKey;
}

export function createBffServer(options: CreateBffServerOptions): http.Server {
  const { config, ports } = options;
  const basePath = config.basePath;

  let cachedPortalJwks: JWTVerifyGetKey | undefined = options.jwksPortalOverride;
  function getPortalJwks(): JWTVerifyGetKey {
    if (!cachedPortalJwks) {
      cachedPortalJwks = createRemoteJWKSet(
        new URL(`${config.portalUrl}/.well-known/jwks.json`)
      );
    }
    return cachedPortalJwks;
  }

  function stripBasePath(pathname: string): string | null {
    if (!basePath) return pathname;
    if (pathname === basePath) return "/";
    if (pathname.startsWith(`${basePath}/`)) {
      return pathname.slice(basePath.length);
    }
    return null;
  }

  async function verifyPortalIdToken(req: http.IncomingMessage): Promise<boolean> {
    const token = extractBearer(req);
    if (!token) return false;
    const res = await executarAcesso(
      token,
      "portal-caller@internal",
      {
        jwksGoogle: config.jwksGoogle,
        audienceEsperada: config.publicOrigin,
        issuerEsperado: config.issuerGoogle,
      },
      async () => ({ acesso: true, existe: true })
    );
    return res.ok;
  }

  async function handleSsoHandshake(
    _req: http.IncomingMessage,
    res: http.ServerResponse,
    urlObj: URL
  ): Promise<void> {
    if (!ports) {
      sendJson(res, 503, { erro: "Portas Supabase não configuradas para SSO." });
      return;
    }

    const ticket = urlObj.searchParams.get("ticket") ?? "";
    let createdSessionToken: string | null = null;

    const desfecho = await executarHandshake(
      { ticket },
      {
        configVerificacao: {
          jwks: getPortalJwks() as unknown as JWK,
          audienceEsperada: config.publicOrigin,
          issuerEsperado: config.portalIssuer,
        },
        consumirJti: (jti, expiraEm) => ports.consumirJti(jti, expiraEm),
        verificarProvisionamento: (email) => ports.verificarProvisionamento(email),
        criarSessao: async (email) => {
          createdSessionToken = await ports.criarSessao(email);
        },
        registrarAuditoria: (d, jti, ctx) => ports.registrarAuditoria(d, jti, ctx),
      }
    );

    applySecurityHeaders(res);

    if (desfecho === "aceito" && createdSessionToken) {
      const cookiePath = basePath || "/";
      const isHttps = config.publicOrigin.startsWith("https://");
      const cookieParts = [
        `permaplan_session=${createdSessionToken}`,
        "HttpOnly",
        "SameSite=Lax",
        `Path=${cookiePath}`,
        "Max-Age=604800",
      ];
      if (isHttps) cookieParts.push("Secure");

      res.writeHead(302, {
        "Set-Cookie": cookieParts.join("; "),
        Location: `${config.publicOrigin}/`,
        "Cache-Control": "no-store",
      });
      res.end();
      return;
    }

    if (desfecho === "rejeitado_nao_provisionado") {
      res.writeHead(403, { "Cache-Control": "no-store" });
      res.end();
      return;
    }

    res.writeHead(401, { "Cache-Control": "no-store" });
    res.end();
  }

  async function handleSsoAcesso(
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): Promise<void> {
    if (!ports) {
      sendJson(res, 503, { erro: "Portas Supabase não configuradas para SSO." });
      return;
    }

    const token = extractBearer(req);
    const body = await readJsonBody(req);
    const email = typeof body.email === "string" ? body.email.trim() : "";

    if (!email) {
      sendJson(res, 400, { error: 'campo "email" obrigatório (string não vazia)' });
      return;
    }

    const resultado = await executarAcesso(
      token,
      email,
      {
        jwksGoogle: config.jwksGoogle,
        audienceEsperada: config.publicOrigin,
        issuerEsperado: config.issuerGoogle,
      },
      (e) => ports.obterAcesso(e)
    );

    if (!resultado.ok) {
      sendJson(res, 401, { acesso: false });
      return;
    }

    sendJson(res, 200, {
      acesso: resultado.acesso,
      existe: resultado.existe,
      perfil: resultado.perfil,
    });
  }

  async function handleSsoAcessosGet(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    urlObj: URL
  ): Promise<void> {
    if (!ports) {
      sendJson(res, 503, { erro: "Portas Supabase não configuradas." });
      return;
    }
    if (!(await verifyPortalIdToken(req))) {
      sendJson(res, 401, { erro: "Não autorizado." });
      return;
    }

    const solicitacaoId =
      urlObj.searchParams.get("solicitacao") ||
      urlObj.searchParams.get("solicitacaoId") ||
      urlObj.searchParams.get("id");
    const email = urlObj.searchParams.get("email");

    if (solicitacaoId && !UUID_REGEX.test(solicitacaoId)) {
      sendJson(res, 400, { erro: "ID de solicitação inválido (UUID esperado)." });
      return;
    }

    const [{ perfis, aprovadores }, solicitacao] = await Promise.all([
      ports.listarPerfisEAprovadores(),
      ports.buscarSolicitacao({ solicitacaoId, email }),
    ]);

    sendJson(res, 200, {
      modulo: "perma-plan",
      moduloNome: "PermaPlan",
      perfis,
      aprovadores,
      solicitacao,
    });
  }

  async function handleSsoAcessosPost(
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): Promise<void> {
    if (!ports) {
      sendJson(res, 503, { erro: "Portas Supabase não configuradas." });
      return;
    }
    if (!(await verifyPortalIdToken(req))) {
      sendJson(res, 401, { erro: "Não autorizado." });
      return;
    }

    const body = await readJsonBody(req);
    const acao = typeof body.acao === "string" ? body.acao.trim() : "";

    try {
      if (acao === "solicitar") {
        const email = typeof body.email === "string" ? body.email.trim() : "";
        if (!email) {
          sendJson(res, 400, { erro: "O campo 'email' é obrigatório para solicitar acesso." });
          return;
        }
        const nome = typeof body.nome === "string" ? body.nome.slice(0, 255) : undefined;
        const justificativa =
          typeof body.justificativa === "string"
            ? body.justificativa.slice(0, 1000)
            : undefined;

        const resultado = await ports.solicitarAcesso({ email, nome, justificativa });
        sendJson(res, 200, { modulo: "perma-plan", ...resultado });
        return;
      }

      if (acao === "aprovar") {
        const perfil = typeof body.perfil === "string" ? body.perfil.trim() : "";
        if (!perfil) {
          sendJson(res, 400, { erro: "O campo 'perfil' é obrigatório para aprovar acesso." });
          return;
        }
        const solicitacaoId =
          typeof body.solicitacaoId === "string"
            ? body.solicitacaoId
            : typeof body.solicitacao_id === "string"
              ? body.solicitacao_id
              : typeof body.solicitacao === "string"
                ? body.solicitacao
                : undefined;

        if (solicitacaoId && !UUID_REGEX.test(solicitacaoId)) {
          sendJson(res, 400, { erro: "ID de solicitação inválido (UUID esperado)." });
          return;
        }

        const aprovadoPorEmail =
          typeof body.aprovadoPorEmail === "string"
            ? body.aprovadoPorEmail
            : typeof body.decididoPorEmail === "string"
              ? body.decididoPorEmail
              : typeof body.decidido_por_email === "string"
                ? body.decidido_por_email
                : undefined;

        const resultado = await ports.aprovarAcesso({
          solicitacaoId,
          email: typeof body.email === "string" ? body.email : undefined,
          nome: typeof body.nome === "string" ? body.nome : undefined,
          perfil,
          aprovadoPorEmail,
        });
        sendJson(res, 200, { modulo: "perma-plan", ...resultado });
        return;
      }

      if (acao === "recusar") {
        const solicitacaoId = (
          typeof body.solicitacaoId === "string"
            ? body.solicitacaoId
            : typeof body.solicitacao_id === "string"
              ? body.solicitacao_id
              : typeof body.solicitacao === "string"
                ? body.solicitacao
                : ""
        ).trim();

        if (!solicitacaoId || !UUID_REGEX.test(solicitacaoId)) {
          sendJson(res, 400, { erro: "ID de solicitação inválido (UUID esperado)." });
          return;
        }

        const motivoRecusa =
          typeof body.motivoRecusa === "string"
            ? body.motivoRecusa.slice(0, 1000)
            : typeof body.motivo_recusa === "string"
              ? body.motivo_recusa.slice(0, 1000)
              : undefined;

        const recusadoPorEmail =
          typeof body.recusadoPorEmail === "string"
            ? body.recusadoPorEmail
            : typeof body.decididoPorEmail === "string"
              ? body.decididoPorEmail
              : typeof body.decidido_por_email === "string"
                ? body.decidido_por_email
                : undefined;

        const resultado = await ports.recusarAcesso({
          solicitacaoId,
          motivoRecusa,
          recusadoPorEmail,
        });
        sendJson(res, 200, { modulo: "perma-plan", ...resultado });
        return;
      }

      sendJson(res, 400, { erro: "Ação inválida. Use 'solicitar', 'aprovar' ou 'recusar'." });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Erro interno ao processar acesso.";
      let status = 400;
      if (msg.includes("já foi analisada")) status = 409;
      else if (msg.includes("não encontrada")) status = 404;
      sendJson(res, status, { erro: msg });
    }
  }

  async function proxyToGoApi(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    targetPathWithQuery: string
  ): Promise<void> {
    const upstreamUrl = new URL(`${config.apiUpstreamUrl}${targetPathWithQuery}`);
    const isHttps = upstreamUrl.protocol === "https:";
    const transport = isHttps ? https : http;

    const headers: http.OutgoingHttpHeaders = { ...req.headers };
    const originalHost = req.headers["x-forwarded-host"] || req.headers.host;
    if (originalHost) {
      headers["x-forwarded-host"] = String(originalHost);
    }
    headers.host = upstreamUrl.host;
    delete headers.connection;

    const cloudRunToken = await getCloudRunIdToken(config.apiUpstreamUrl);
    if (cloudRunToken) {
      // Usa exclusivamente X-Serverless-Authorization para o IAM do Cloud Run,
      // sem sobrescrever Authorization para o Go ler o cookie permaplan_session.
      headers["x-serverless-authorization"] = `Bearer ${cloudRunToken}`;
    }

    const proxyReq = transport.request(
      {
        protocol: upstreamUrl.protocol,
        hostname: upstreamUrl.hostname,
        port: upstreamUrl.port || (isHttps ? 443 : 80),
        path: `${upstreamUrl.pathname}${upstreamUrl.search}`,
        method: req.method,
        headers,
      },
      (proxyRes) => {
        applySecurityHeaders(res);
        const resHeaders: http.OutgoingHttpHeaders = { ...proxyRes.headers };
        // Desabilita buffering para SSE em proxies intermediários
        if (String(proxyRes.headers["content-type"] || "").includes("text/event-stream")) {
          resHeaders["x-accel-buffering"] = "no";
          resHeaders["cache-control"] = "no-cache, no-transform";
        }
        res.writeHead(proxyRes.statusCode || 502, resHeaders);
        res.flushHeaders();
        proxyRes.pipe(res);
      }
    );

    proxyReq.on("error", (err) => {
      logJson("ERROR", "Falha no proxy para permaplan-api", {
        erro: err.message,
        target: targetPathWithQuery,
      });
      if (!res.headersSent) {
        sendJson(res, 502, { error: "Upstream API indisponível" });
      } else {
        res.end();
      }
    });

    res.on("close", () => {
      if (!res.writableEnded) {
        proxyReq.destroy();
      }
    });

    req.pipe(proxyReq);
  }

  function serveStaticSpa(
    _req: http.IncomingMessage,
    res: http.ServerResponse,
    subPath: string
  ): void {
    applySecurityHeaders(res);
    const decoded = decodeURIComponent(subPath);
    const safeRelative = path.normalize(decoded).replace(/^(\.\.[/\\])+/, "");
    let candidate = path.join(config.staticDir, safeRelative);

    if (!candidate.startsWith(config.staticDir)) {
      res.writeHead(403);
      res.end("Forbidden");
      return;
    }

    if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
      candidate = path.join(candidate, "index.html");
    }

    if (!fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) {
      candidate = path.join(config.staticDir, "index.html");
    }

    if (!fs.existsSync(candidate)) {
      res.writeHead(404);
      res.end("Not Found");
      return;
    }

    const ext = path.extname(candidate).toLowerCase();
    const mime = MIME_TYPES[ext] || "application/octet-stream";
    const isHashedAsset = subPath.startsWith("/assets/");

    res.writeHead(200, {
      "Content-Type": mime,
      "Cache-Control": isHashedAsset
        ? "public, max-age=31536000, immutable"
        : "no-cache",
    });
    fs.createReadStream(candidate).pipe(res);
  }

  return http.createServer(async (req, res) => {
    try {
      const urlObj = new URL(req.url || "/", "http://localhost");
      const pathname = urlObj.pathname;

      if (pathname === "/healthz" || (basePath && pathname === `${basePath}/healthz`)) {
        sendJson(res, 200, { ok: true, service: "permaplan-bff", base_path: basePath || "/" });
        return;
      }

      if (basePath && pathname === basePath) {
        applySecurityHeaders(res);
        res.writeHead(302, { Location: `${basePath}/${urlObj.search}` });
        res.end();
        return;
      }

      const subPath = stripBasePath(pathname);
      if (subPath === null) {
        res.writeHead(404);
        res.end("Not Found");
        return;
      }

      if (req.method === "GET" && subPath === "/auth/sso") {
        await handleSsoHandshake(req, res, urlObj);
        return;
      }

      if (req.method === "POST" && subPath === "/api/sso/acesso") {
        await handleSsoAcesso(req, res);
        return;
      }

      if (req.method === "GET" && subPath === "/api/sso/acessos") {
        await handleSsoAcessosGet(req, res, urlObj);
        return;
      }

      if (req.method === "POST" && subPath === "/api/sso/acessos") {
        await handleSsoAcessosPost(req, res);
        return;
      }

      if (subPath === "/api" || subPath.startsWith("/api/")) {
        await proxyToGoApi(req, res, `${subPath}${urlObj.search}`);
        return;
      }

      serveStaticSpa(req, res, subPath);
    } catch (err) {
      logJson("ERROR", "Erro não tratado no BFF", {
        erro: err instanceof Error ? err.message : String(err),
        path: req.url,
      });
      if (!res.headersSent) {
        sendJson(res, 500, { error: "Erro interno no servidor" });
      }
    }
  });
}
