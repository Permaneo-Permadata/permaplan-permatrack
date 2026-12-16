import { registerTracing, logJson } from "./tracing.js";

registerTracing();

import { loadConfigFromEnv } from "./config.js";
import { createBffServer } from "./server.js";
import { createSupabasePorts } from "./supabase-ports.js";

const config = loadConfigFromEnv();
const ports =
  config.supabaseUrl && config.supabaseServiceRoleKey
    ? createSupabasePorts(config.supabaseUrl, config.supabaseServiceRoleKey)
    : null;

const server = createBffServer({ config, ports });

server.listen(config.port, "0.0.0.0", () => {
  logJson("INFO", "PermaPlan Thin BFF iniciado", {
    port: config.port,
    base_path: config.basePath || "/",
    public_origin: config.publicOrigin,
    api_upstream: config.apiUpstreamUrl,
    sso_enabled: Boolean(ports),
  });
});
