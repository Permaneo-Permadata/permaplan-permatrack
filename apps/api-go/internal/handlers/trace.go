package handlers

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"io"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"
	"sync"
	"time"
)

type traceCtxKey struct{}

// TraceContext carrega o contexto W3C (traceparent / tracestate) recebido do Portal/BFF.
type TraceContext struct {
	TraceID     string
	SpanID      string
	Flags       string
	TraceState  string
	Traceparent string
}

var w3cTraceparentRe = regexp.MustCompile(`^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$`)

func randomHex(nBytes int) string {
	b := make([]byte, nBytes)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func ParseOrCreateTraceContext(r *http.Request) TraceContext {
	raw := strings.TrimSpace(r.Header.Get("traceparent"))
	state := strings.TrimSpace(r.Header.Get("tracestate"))

	if m := w3cTraceparentRe.FindStringSubmatch(strings.ToLower(raw)); len(m) == 4 {
		traceID := m[1]
		flags := m[3]
		if traceID != strings.Repeat("0", 32) {
			newSpanID := randomHex(8)
			return TraceContext{
				TraceID:     traceID,
				SpanID:      newSpanID,
				Flags:       flags,
				TraceState:  state,
				Traceparent: "00-" + traceID + "-" + newSpanID + "-" + flags,
			}
		}
	}

	traceID := randomHex(16)
	spanID := randomHex(8)
	return TraceContext{
		TraceID:     traceID,
		SpanID:      spanID,
		Flags:       "01",
		TraceState:  state,
		Traceparent: "00-" + traceID + "-" + spanID + "-01",
	}
}

func WithTraceContext(ctx context.Context, tc TraceContext) context.Context {
	return context.WithValue(ctx, traceCtxKey{}, tc)
}

func TraceContextFrom(ctx context.Context) (TraceContext, bool) {
	tc, ok := ctx.Value(traceCtxKey{}).(TraceContext)
	return tc, ok
}

// CloudLoggingTraceField retorna o valor formatado para `logging.googleapis.com/trace`.
func CloudLoggingTraceField(ctx context.Context) (string, string) {
	tc, ok := TraceContextFrom(ctx)
	if !ok || tc.TraceID == "" {
		return "", ""
	}
	projectID := strings.TrimSpace(os.Getenv("GCP_PROJECT_ID"))
	if projectID == "" {
		projectID = strings.TrimSpace(os.Getenv("GOOGLE_CLOUD_PROJECT"))
	}
	if projectID != "" {
		return "projects/" + projectID + "/traces/" + tc.TraceID, tc.SpanID
	}
	return tc.TraceID, tc.SpanID
}

// InjectOutboundTraceAndCloudRunAuth propaga traceparent W3C e anexa Google OIDC ID Token
// quando o serviço de destino roda no Cloud Run (https://) com --no-allow-unauthenticated.
func InjectOutboundTraceAndCloudRunAuth(ctx context.Context, req *http.Request, audienceURL string) {
	if tc, ok := TraceContextFrom(ctx); ok && tc.Traceparent != "" {
		req.Header.Set("traceparent", tc.Traceparent)
		if tc.TraceState != "" {
			req.Header.Set("tracestate", tc.TraceState)
		}
	}
	if strings.HasPrefix(audienceURL, "https://") {
		if tok := fetchGCPMetadataIDToken(ctx, audienceURL); tok != "" {
			req.Header.Set("Authorization", "Bearer "+tok)
		}
	}
}

var (
	gcpTokenMu    sync.Mutex
	gcpTokenCache = map[string]struct {
		token     string
		expiresAt time.Time
	}{}
)

func fetchGCPMetadataIDToken(ctx context.Context, audienceURL string) string {
	aud := strings.TrimRight(strings.TrimSpace(audienceURL), "/")
	gcpTokenMu.Lock()
	if cached, ok := gcpTokenCache[aud]; ok && time.Now().Before(cached.expiresAt) {
		gcpTokenMu.Unlock()
		return cached.token
	}
	gcpTokenMu.Unlock()

	metaURL := "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity?audience=" + url.QueryEscape(aud)
	reqCtx, cancel := context.WithTimeout(ctx, 1500*time.Millisecond)
	defer cancel()

	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, metaURL, nil)
	if err != nil {
		return ""
	}
	req.Header.Set("Metadata-Flavor", "Google")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return ""
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return ""
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 8192))
	if err != nil {
		return ""
	}
	tok := strings.TrimSpace(string(raw))
	if tok == "" {
		return ""
	}

	gcpTokenMu.Lock()
	gcpTokenCache[aud] = struct {
		token     string
		expiresAt time.Time
	}{token: tok, expiresAt: time.Now().Add(50 * time.Minute)}
	gcpTokenMu.Unlock()
	return tok
}
