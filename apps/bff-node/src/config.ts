import path from "node:path";

export interface BffConfig {
  port: number;
  basePath: string;
  publicOrigin: string;
  portalUrl: string;
  portalIssuer: string;
  apiUpstreamUrl: string;
  staticDir: string;
  supabaseUrl: string;
  supabaseServiceRoleKey: string;
  jwksGoogle: string;
  issuerGoogle: string;
}

function stripTrailingSlash(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

function normalizeBasePath(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed || trimmed === "/") return "";
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

export function loadConfigFromEnv(env: NodeJS.ProcessEnv = process.env): BffConfig {
  const port = Number(env.PORT || "8080") || 8080;
  const basePath = normalizeBasePath(env.BASE_PATH ?? "/perma-plan");
  const portalUrl = stripTrailingSlash(env.PORTAL_URL || "https://permahub.com.br");
  const portalIssuer = stripTrailingSlash(env.PORTAL_ISSUER || portalUrl);
  const publicOrigin = stripTrailingSlash(
    env.PUBLIC_ORIGIN ||
      (basePath ? `${portalUrl}${basePath}` : `http://localhost:${port}`)
  );
  const apiUpstreamUrl = stripTrailingSlash(
    env.API_UPSTREAM_URL || "http://127.0.0.1:8080"
  );
  const staticDir = path.resolve(env.STATIC_DIR || "./public");

  return {
    port,
    basePath,
    publicOrigin,
    portalUrl,
    portalIssuer,
    apiUpstreamUrl,
    staticDir,
    supabaseUrl: stripTrailingSlash(env.SUPABASE_URL || ""),
    supabaseServiceRoleKey: (env.SUPABASE_SERVICE_ROLE_KEY || "").trim(),
    jwksGoogle: (
      env.JWKS_GOOGLE_URL || "https://www.googleapis.com/oauth2/v3/certs"
    ).trim(),
    issuerGoogle: (
      env.ISSUER_GOOGLE || "https://accounts.google.com"
    ).trim(),
  };
}
