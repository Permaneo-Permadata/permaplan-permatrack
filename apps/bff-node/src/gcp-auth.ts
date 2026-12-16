interface CachedToken {
  token: string;
  expiresAtMs: number;
}

const tokenCache = new Map<string, CachedToken>();

/**
 * Obtém um Google OIDC ID Token via Metadata Server do GCP para autenticar
 * chamadas Cloud Run -> Cloud Run (--no-allow-unauthenticated).
 * Em ambiente local (HTTP interno / Docker Compose), retorna null sem erro.
 */
export async function getCloudRunIdToken(audienceUrl: string): Promise<string | null> {
  if (!audienceUrl.startsWith("https://")) {
    return null;
  }

  const normalizedAudience = audienceUrl.replace(/\/+$/, "");
  const cached = tokenCache.get(normalizedAudience);
  if (cached && cached.expiresAtMs > Date.now() + 60_000) {
    return cached.token;
  }

  const metadataUrl = `http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity?audience=${encodeURIComponent(
    normalizedAudience
  )}`;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    const res = await fetch(metadataUrl, {
      headers: { "Metadata-Flavor": "Google" },
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (!res.ok) return null;
    const token = (await res.text()).trim();
    if (!token) return null;

    // Tokens OIDC do Cloud Run expiram em ~60 min; fazemos cache por 50 min.
    tokenCache.set(normalizedAudience, {
      token,
      expiresAtMs: Date.now() + 50 * 60_000,
    });
    return token;
  } catch {
    return null;
  }
}
