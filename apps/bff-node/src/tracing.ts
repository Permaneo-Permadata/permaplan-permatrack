import { trace } from "@opentelemetry/api";
import { HttpInstrumentation } from "@opentelemetry/instrumentation-http";
import { UndiciInstrumentation } from "@opentelemetry/instrumentation-undici";
import { NodeSDK, resources } from "@opentelemetry/sdk-node";
import {
  ParentBasedSampler,
  TraceIdRatioBasedSampler,
} from "@opentelemetry/sdk-trace-base";
import { TraceExporter as CloudTraceExporter } from "@google-cloud/opentelemetry-cloud-trace-exporter";

const SERVICE_NAME = process.env.OTEL_SERVICE_NAME || "permahub-modulo-permaplan-web";
const TETO_SHUTDOWN_MS = 8_000;

export function logJson(
  severity: "INFO" | "WARNING" | "ERROR",
  message: string,
  extra: Record<string, unknown> = {},
  explicitTraceId?: string
): void {
  const projectId = (
    process.env.GCP_PROJECT_ID ||
    process.env.GOOGLE_CLOUD_PROJECT ||
    ""
  ).trim();

  const spanCtx = trace.getActiveSpan()?.spanContext();
  const traceId = explicitTraceId || spanCtx?.traceId;
  const spanId = spanCtx?.spanId;

  const entry: Record<string, unknown> = {
    severity,
    message,
    service: SERVICE_NAME,
    timestamp: new Date().toISOString(),
    ...extra,
  };

  if (traceId && /^[0-9a-f]{32}$/.test(traceId)) {
    entry["logging.googleapis.com/trace"] = projectId
      ? `projects/${projectId}/traces/${traceId}`
      : traceId;
  }
  if (spanId && /^[0-9a-f]{16}$/.test(spanId)) {
    entry["logging.googleapis.com/spanId"] = spanId;
  }

  const line = JSON.stringify(entry);
  if (severity === "ERROR") {
    process.stderr.write(`${line}\n`);
  } else {
    process.stdout.write(`${line}\n`);
  }
}

export function registerTracing(): void {
  if (process.env.NODE_ENV === "test" || process.env.OTEL_SDK_DISABLED === "true") {
    return;
  }

  const ratioRaw = Number(process.env.OTEL_TRACES_SAMPLER_ARG ?? "1");
  const ratio = Number.isFinite(ratioRaw) && ratioRaw >= 0 && ratioRaw <= 1 ? ratioRaw : 1;

  let traceExporter: CloudTraceExporter | undefined;
  try {
    if (process.env.GCP_PROJECT_ID || process.env.GOOGLE_CLOUD_PROJECT || process.env.K_SERVICE) {
      traceExporter = new CloudTraceExporter();
    }
  } catch (err) {
    logJson("WARNING", "Falha ao inicializar CloudTraceExporter; seguindo sem exportação remota", {
      erro: err instanceof Error ? err.message : String(err),
    });
  }

  const sdk = new NodeSDK({
    ...(traceExporter ? { traceExporter } : {}),
    resource: resources.resourceFromAttributes({
      "service.name": SERVICE_NAME,
      "service.version": "1.0.0",
    }),
    sampler: new ParentBasedSampler({
      root: new TraceIdRatioBasedSampler(ratio),
    }),
    instrumentations: [new HttpInstrumentation(), new UndiciInstrumentation()],
  });

  sdk.start();

  let shuttingDown = false;
  process.on("SIGTERM", () => {
    if (shuttingDown) return;
    shuttingDown = true;
    const timeout = new Promise<void>((resolve) => setTimeout(resolve, TETO_SHUTDOWN_MS));
    Promise.race([sdk.shutdown().catch(() => undefined), timeout]).finally(() => {
      process.exit(0);
    });
  });
}
