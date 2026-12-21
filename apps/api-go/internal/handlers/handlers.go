package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/permaneo/permaplan-api/internal/db"
	"github.com/permaneo/permaplan-api/internal/models"
	"github.com/permaneo/permaplan-api/internal/sla"
	"github.com/permaneo/permaplan-api/internal/sse"
)

type Config struct {
	AuthMode           string
	AllowHeaderSwitch  bool
	DefaultDevUserID   string
	IAServiceURL       string
	GoogleClientID     string
	GoogleTokenInfoURL string
	GoogleJWKSURL      string
	WebhookToken       string
	AllowedDomains     []string
	CORSOrigins        []string
	NowFn              func() time.Time
}

type API struct {
	store              *db.Store
	hub                *sse.Hub
	ia                 *IAClient
	jwks               *GoogleJWKSCache
	logger             *slog.Logger
	authMode           string
	allowHeaderSwitch  bool
	defaultDevUserID   string
	googleClientID     string
	googleTokenInfoURL string
	webhookToken       string
	allowedDomains     []string
	corsOrigins        map[string]bool
	nowFn              func() time.Time
}

func newStructuredLogger() *slog.Logger {
	lvlStr := strings.ToLower(strings.TrimSpace(os.Getenv("LOG_LEVEL")))
	lvl := slog.LevelInfo
	switch lvlStr {
	case "debug":
		lvl = slog.LevelDebug
	case "warn", "warning":
		lvl = slog.LevelWarn
	case "error":
		lvl = slog.LevelError
	}
	return slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: lvl}))
}

func DefaultConfigFromEnv() Config {
	authMode := strings.ToLower(strings.TrimSpace(os.Getenv("AUTH_MODE")))
	if authMode == "" {
		authMode = "development"
	}
	allowSwitch := authMode != "production"
	if raw := strings.TrimSpace(os.Getenv("AUTH_ALLOW_HEADER_SWITCH")); raw != "" {
		allowSwitch = strings.EqualFold(raw, "true") || raw == "1"
	}
	devUID := strings.TrimSpace(os.Getenv("DEFAULT_DEV_USER_ID"))
	if devUID == "" {
		devUID = "usr_vp"
	}
	iaURL := strings.TrimSpace(os.Getenv("IA_SERVICE_URL"))
	if iaURL == "" {
		iaURL = "http://127.0.0.1:8090"
	}
	gClientID := strings.TrimSpace(os.Getenv("GOOGLE_CLIENT_ID"))
	if gClientID == "" {
		gClientID = strings.TrimSpace(os.Getenv("GOOGLE_OAUTH_CLIENT_ID"))
	}
	gJWKSURL := strings.TrimSpace(os.Getenv("GOOGLE_JWKS_URL"))
	if gJWKSURL == "" {
		gJWKSURL = defaultGoogleJWKSURL
	}
	webhookTok := strings.TrimSpace(os.Getenv("HARN_WEBHOOK_TOKEN"))
	var allowedDomains []string
	if rawDomains := strings.TrimSpace(os.Getenv("ALLOWED_GOOGLE_DOMAINS")); rawDomains != "" {
		for _, p := range strings.Split(rawDomains, ",") {
			if trimmed := strings.TrimSpace(p); trimmed != "" {
				allowedDomains = append(allowedDomains, trimmed)
			}
		}
	}

	origins := []string{
		"http://localhost:5173",
		"http://127.0.0.1:5173",
		"http://localhost:5174",
		"http://127.0.0.1:5174",
		"http://localhost:4173",
		"http://localhost:4174",
		"http://127.0.0.1:4174",
		"http://localhost:8080",
		"http://localhost:8081",
		"http://127.0.0.1:8081",
	}
	if extra := strings.TrimSpace(os.Getenv("CORS_ORIGIN")); extra != "" {
		for _, p := range strings.Split(extra, ",") {
			if trimmed := strings.TrimSpace(p); trimmed != "" {
				origins = append(origins, trimmed)
			}
		}
	}
	return Config{
		AuthMode:           authMode,
		AllowHeaderSwitch:  allowSwitch,
		DefaultDevUserID:   devUID,
		IAServiceURL:       iaURL,
		GoogleClientID:     gClientID,
		GoogleTokenInfoURL: "https://oauth2.googleapis.com/tokeninfo",
		GoogleJWKSURL:      gJWKSURL,
		WebhookToken:       webhookTok,
		AllowedDomains:     allowedDomains,
		CORSOrigins:        origins,
		NowFn:              func() time.Time { return time.Now().UTC() },
	}
}

func (a *API) getWebhookToken() string {
	if strings.TrimSpace(a.webhookToken) != "" {
		return strings.TrimSpace(a.webhookToken)
	}
	return strings.TrimSpace(os.Getenv("HARN_WEBHOOK_TOKEN"))
}

// JWKSCache exposes the GoogleJWKSCache for test instrumentation.
func (a *API) JWKSCache() *GoogleJWKSCache {
	return a.jwks
}

func NewAPI(store *db.Store, hub *sse.Hub, cfg Config) *API {
	if cfg.NowFn == nil {
		cfg.NowFn = func() time.Time { return time.Now().UTC() }
	}
	if cfg.DefaultDevUserID == "" {
		cfg.DefaultDevUserID = "usr_vp"
	}
	if cfg.GoogleTokenInfoURL == "" {
		cfg.GoogleTokenInfoURL = "https://oauth2.googleapis.com/tokeninfo"
	}
	if cfg.GoogleJWKSURL == "" {
		cfg.GoogleJWKSURL = defaultGoogleJWKSURL
	}
	originMap := make(map[string]bool, len(cfg.CORSOrigins))
	for _, o := range cfg.CORSOrigins {
		clean := strings.TrimRight(strings.TrimSpace(o), "/")
		if clean != "" {
			originMap[clean] = true
		}
	}
	return &API{
		store:              store,
		hub:                hub,
		ia:                 NewIAClient(cfg.IAServiceURL),
		jwks:               NewGoogleJWKSCache(cfg.GoogleJWKSURL),
		logger:             newStructuredLogger(),
		authMode:           cfg.AuthMode,
		allowHeaderSwitch:  cfg.AllowHeaderSwitch,
		defaultDevUserID:   cfg.DefaultDevUserID,
		googleClientID:     cfg.GoogleClientID,
		googleTokenInfoURL: cfg.GoogleTokenInfoURL,
		webhookToken:       cfg.WebhookToken,
		allowedDomains:     cfg.AllowedDomains,
		corsOrigins:        originMap,
		nowFn:              cfg.NowFn,
	}
}

func (a *API) Router() http.Handler {
	mux := http.NewServeMux()

	// 3.1 Health, Corporate Google Auth, Session & Global Main Admin RBAC
	mux.HandleFunc("GET /api/health", a.handleHealth)
	mux.HandleFunc("GET /api/auth/config", a.handleAuthConfig)
	mux.HandleFunc("POST /api/auth/login", a.handleLogin)
	mux.HandleFunc("POST /api/auth/google", a.handleGoogleAuth)
	mux.HandleFunc("POST /api/auth/logout", a.handleLogout)
	mux.HandleFunc("GET /api/me", a.requireSignedIn(a.handleMe))

	mux.HandleFunc("GET /api/admin/users", a.requireMainAdmin(a.handleAdminListUsers))
	mux.HandleFunc("POST /api/admin/users", a.requireMainAdmin(a.handleAdminCreateUser))
	mux.HandleFunc("POST /api/admin/users/sync-workspace", a.requireMainAdmin(a.handleAdminSyncWorkspace))
	mux.HandleFunc("PATCH /api/admin/users/{id}", a.requireMainAdmin(a.handleAdminUpdateUser))
	mux.HandleFunc("DELETE /api/admin/users/{id}", a.requireMainAdmin(a.handleAdminDeleteUser))

	mux.HandleFunc("GET /api/admin/areas", a.requireMainAdmin(a.handleAdminListAreas))
	mux.HandleFunc("POST /api/admin/areas", a.requireMainAdmin(a.handleAdminCreateArea))
	mux.HandleFunc("PATCH /api/admin/areas/{areaId}", a.requireMainAdmin(a.handleAdminUpdateArea))
	mux.HandleFunc("DELETE /api/admin/areas/{areaId}", a.requireMainAdmin(a.handleAdminDeleteArea))
	mux.HandleFunc("POST /api/admin/areas/{areaId}/assign", a.requireMainAdmin(a.handleAdminAssignArea))

	mux.HandleFunc("GET /api/admin/groups", a.requireMainAdmin(a.handleAdminListGroups))
	mux.HandleFunc("POST /api/admin/groups", a.requireMainAdmin(a.handleAdminCreateGroup))
	mux.HandleFunc("PATCH /api/admin/groups/{groupId}", a.requireMainAdmin(a.handleAdminUpdateGroup))
	mux.HandleFunc("DELETE /api/admin/groups/{groupId}", a.requireMainAdmin(a.handleAdminDeleteGroup))
	mux.HandleFunc("PUT /api/admin/groups/{groupId}/members", a.requireMainAdmin(a.handleAdminSetGroupMembers))
	mux.HandleFunc("POST /api/admin/groups/{groupId}/grant-space", a.requireMainAdmin(a.handleAdminGrantGroupSpace))

	// 3.2 Spaces & Space Memberships (Per-Space Isolation)
	mux.HandleFunc("GET /api/spaces", a.requireSignedIn(a.handleListSpaces))
	mux.HandleFunc("POST /api/spaces", a.requireMainAdmin(a.handleCreateSpace))
	mux.HandleFunc("DELETE /api/spaces/{spaceKey}", a.requireMainAdmin(a.handleDeleteSpace))

	mux.HandleFunc("GET /api/spaces/{spaceKey}/members", a.requireSpaceRole("user", a.handleListSpaceMembers))
	mux.HandleFunc("POST /api/spaces/{spaceKey}/members", a.requireSpaceRole("space_admin", a.handleAddSpaceMember))
	mux.HandleFunc("PATCH /api/spaces/{spaceKey}/members/{memberId}", a.requireSpaceRole("space_admin", a.handleUpdateSpaceMember))
	mux.HandleFunc("DELETE /api/spaces/{spaceKey}/members/{memberId}", a.requireSpaceRole("space_admin", a.handleDeleteSpaceMember))

	// 3.3 Space Schema & No-Code Customization (Statuses, Priorities, Custom Fields)
	mux.HandleFunc("GET /api/spaces/{spaceKey}/schema", a.requireSpaceRole("user", a.handleGetSpaceSchema))

	mux.HandleFunc("POST /api/spaces/{spaceKey}/statuses", a.requireSpaceRole("editor", a.handleCreateStatus))
	mux.HandleFunc("PATCH /api/spaces/{spaceKey}/statuses/reorder", a.requireSpaceRole("editor", a.handleReorderStatuses))
	mux.HandleFunc("PATCH /api/spaces/{spaceKey}/statuses/{statusId}", a.requireSpaceRole("editor", a.handleUpdateStatus))
	mux.HandleFunc("DELETE /api/spaces/{spaceKey}/statuses/{statusId}", a.requireSpaceRole("editor", a.handleDeleteStatus))

	mux.HandleFunc("POST /api/spaces/{spaceKey}/priorities", a.requireSpaceRole("editor", a.handleCreatePriority))
	mux.HandleFunc("PATCH /api/spaces/{spaceKey}/priorities/reorder", a.requireSpaceRole("editor", a.handleReorderPriorities))
	mux.HandleFunc("PATCH /api/spaces/{spaceKey}/priorities/{priorityId}", a.requireSpaceRole("editor", a.handleUpdatePriority))
	mux.HandleFunc("DELETE /api/spaces/{spaceKey}/priorities/{priorityId}", a.requireSpaceRole("editor", a.handleDeletePriority))

	mux.HandleFunc("POST /api/spaces/{spaceKey}/custom-fields", a.requireSpaceRole("editor", a.handleCreateCustomField))
	mux.HandleFunc("PATCH /api/spaces/{spaceKey}/custom-fields/reorder", a.requireSpaceRole("editor", a.handleReorderCustomFields))
	mux.HandleFunc("DELETE /api/spaces/{spaceKey}/custom-fields/{fieldId}", a.requireSpaceRole("editor", a.handleDeleteCustomField))
	mux.HandleFunc("PUT /api/spaces/{spaceKey}/workflow", a.requireSpaceRole("editor", a.handleUpdateSpaceWorkflow))

	// 3.4 Work Items (3-Level Hierarchy + Ledger + Comments + Attachments + Combined Board F3 + Planner F2)
	mux.HandleFunc("GET /api/groups", a.requireSignedIn(a.handleListPublicGroups))
	mux.HandleFunc("GET /api/spaces/combined/items", a.requireSignedIn(a.handleCombinedBoardItems))
	mux.HandleFunc("GET /api/spaces/{spaceKey}/items", a.requireSpaceRole("user", a.handleListSpaceItems))
	mux.HandleFunc("POST /api/spaces/{spaceKey}/items", a.requireSpaceRole("user", a.handleCreateWorkItem))
	mux.HandleFunc("GET /api/items/{itemId}", a.requireSignedIn(a.handleGetItemDetail))
	mux.HandleFunc("PATCH /api/items/{itemId}", a.requireSignedIn(a.handleUpdateWorkItem))
	mux.HandleFunc("POST /api/items/{itemId}/comments", a.requireSignedIn(a.handleAddComment))
	mux.HandleFunc("POST /api/items/{itemId}/plan", a.requireSignedIn(a.handlePlanCard))
	mux.HandleFunc("POST /api/items/{itemId}/apply-plan", a.requireSignedIn(a.handleApplyCardPlan))
	mux.HandleFunc("GET /api/items/{itemId}/attachments", a.requireSignedIn(a.handleListAttachments))
	mux.HandleFunc("POST /api/items/{itemId}/attachments", a.requireSignedIn(a.handleUploadAttachment))
	mux.HandleFunc("GET /api/attachments/{attachmentId}", a.requireSignedIn(a.handleDownloadAttachment))
	mux.HandleFunc("DELETE /api/attachments/{attachmentId}", a.requireSignedIn(a.handleDeleteAttachment))
	mux.HandleFunc("DELETE /api/items/{itemId}", a.requireSignedIn(a.handleDeleteWorkItem))

	// 3.5 Tab 1: Overview + SLA + Hours Allocation
	mux.HandleFunc("GET /api/spaces/{spaceKey}/overview", a.requireSpaceRole("user", a.handleGetOverview))
	mux.HandleFunc("PUT /api/spaces/{spaceKey}/overview-layout", a.requireSpaceRole("editor", a.handleUpdateOverviewLayout))
	mux.HandleFunc("PATCH /api/spaces/{spaceKey}/overview-layout", a.requireSpaceRole("editor", a.handleUpdateOverviewLayout))

	// 3.6 PermaTrack & Copilot IA + AI Planning & SLA Risk + Gantt Cascade + Webhooks (F5) + FinOps (F6)
	mux.HandleFunc("GET /api/permatrack/worklogs", a.requireSignedIn(a.handleListWorklogs))
	mux.HandleFunc("POST /api/permatrack/generate-drafts", a.requireSignedIn(a.handleGenerateDrafts))
	mux.HandleFunc("PATCH /api/permatrack/worklogs/{worklogId}", a.requireSignedIn(a.handleUpdateWorklog))
	mux.HandleFunc("POST /api/copilot/ask", a.requireSignedIn(a.handleCopilotAsk))
	mux.HandleFunc("POST /api/copilot/apply-actions", a.requireSignedIn(a.handleCopilotApplyActions))
	mux.HandleFunc("POST /api/webhooks/agent-run", a.handleAgentRunWebhook)
	mux.HandleFunc("GET /api/finops/status", a.requireSignedIn(a.handleFinOpsStatus))
	mux.HandleFunc("PATCH /api/finops/config", a.requireMainAdmin(a.handleUpdateFinOpsConfig))
	mux.HandleFunc("POST /api/spaces/{spaceKey}/ai-plan-epic", a.requireSpaceRole("editor", a.handleAIPlanEpic))
	mux.HandleFunc("GET /api/spaces/{spaceKey}/sla-risk", a.requireSpaceRole("user", a.handleGetSLARisk))
	mux.HandleFunc("POST /api/spaces/{spaceKey}/gantt/cascade", a.requireSpaceRole("editor", a.handleGanttCascade))

	// 3.7 Real-time SSE Hub (Cross-Space Isolated)
	mux.HandleFunc("GET /api/events", a.requireSignedIn(a.handleEvents))

	return a.withTrace(a.withCORS(a.withOriginGuard(a.withBodyLimit(mux))))
}

func (a *API) withTrace(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		tc := ParseOrCreateTraceContext(r)
		ctx := WithTraceContext(r.Context(), tc)
		w.Header().Set("X-Trace-Id", tc.TraceID)
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

func (a *API) isOriginAllowed(origin string, r *http.Request) bool {
	if origin == "" {
		return true
	}
	if a.corsOrigins[origin] || a.corsOrigins["*"] {
		return true
	}
	// Permite requisições same-origin vindas via reverse proxy (Nginx -> Cloud Run)
	if fwdHost := strings.TrimSpace(r.Header.Get("X-Forwarded-Host")); fwdHost != "" {
		if strings.EqualFold(origin, "https://"+fwdHost) || strings.EqualFold(origin, "http://"+fwdHost) {
			return true
		}
	}
	if reqHost := strings.TrimSpace(r.Host); reqHost != "" {
		if strings.EqualFold(origin, "https://"+reqHost) || strings.EqualFold(origin, "http://"+reqHost) {
			return true
		}
	}
	return false
}

func (a *API) withOriginGuard(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete:
			origin := strings.TrimRight(strings.TrimSpace(r.Header.Get("Origin")), "/")
			if origin != "" && !a.isOriginAllowed(origin, r) {
				writeJSON(w, http.StatusForbidden, map[string]any{
					"ok":     false,
					"code":   "ORIGIN_FORBIDDEN",
					"error":  "Origem HTTP não autorizada para operações de escrita (proteção anti-CSRF)",
					"origin": origin,
				})
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

func (a *API) withBodyLimit(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Body != nil && (r.Method == http.MethodPost || r.Method == http.MethodPut || r.Method == http.MethodPatch) {
			limit := int64(2 << 20)
			if r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/attachments") {
				limit = 12 << 20
			}
			r.Body = http.MaxBytesReader(w, r.Body, limit)
		}
		next.ServeHTTP(w, r)
	})
}

func (a *API) withCORS(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		if origin != "" && (a.corsOrigins[origin] || a.corsOrigins["*"] || (a.authMode != "production" && strings.HasPrefix(origin, "http://localhost:")) || (a.authMode != "production" && strings.HasPrefix(origin, "http://127.0.0.1:"))) {
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Vary", "Origin")
			w.Header().Set("Access-Control-Allow-Credentials", "true")
			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
			w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization, X-User-Id, X-User-Email, X-Webhook-Token, Accept, Cache-Control")
		}
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func writeEnvelope(w http.ResponseWriter, status int, primary any, wrapperKey string, extras map[string]any) {
	raw, err := json.Marshal(primary)
	if err != nil {
		writeJSON(w, status, primary)
		return
	}
	merged := map[string]any{}
	_ = json.Unmarshal(raw, &merged)
	if wrapperKey != "" {
		merged[wrapperKey] = primary
	}
	for k, v := range extras {
		merged[k] = v
	}
	writeJSON(w, status, merged)
}

func mapStoreError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, db.ErrMainAdminProtected):
		writeJSON(w, http.StatusForbidden, map[string]any{"ok": false, "code": "MAIN_ADMIN_PROTECTED", "error": err.Error()})
	case errors.Is(err, db.ErrAntiLockout):
		writeJSON(w, http.StatusForbidden, map[string]any{"ok": false, "code": "ANTI_LOCKOUT", "error": err.Error()})
	case errors.Is(err, db.ErrForbidden):
		writeJSON(w, http.StatusForbidden, map[string]any{"ok": false, "code": "FORBIDDEN", "error": err.Error()})
	case errors.Is(err, db.ErrNotFound):
		writeJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": err.Error()})
	case errors.Is(err, db.ErrConflict):
		writeJSON(w, http.StatusConflict, map[string]any{"ok": false, "code": "CONFLICT", "error": err.Error()})
	case errors.Is(err, db.ErrNoteRequired):
		writeJSON(w, http.StatusUnprocessableEntity, map[string]any{"ok": false, "code": "NOTE_REQUIRED", "error": err.Error()})
	case errors.Is(err, db.ErrInvalidInput):
		writeJSON(w, http.StatusUnprocessableEntity, map[string]any{"ok": false, "error": err.Error()})
	default:
		msg := strings.ToLower(err.Error())
		if strings.Contains(msg, "foreign key") || strings.Contains(msg, "23503") {
			writeJSON(w, http.StatusUnprocessableEntity, map[string]any{"ok": false, "code": "INVALID_REFERENCE", "error": "Referência inválida informada (registro relacionado não existe)."})
			return
		}
		if strings.Contains(msg, "unique constraint") || strings.Contains(msg, "23505") {
			writeJSON(w, http.StatusConflict, map[string]any{"ok": false, "code": "CONFLICT", "error": "Já existe um registro com esses dados."})
			return
		}
		slog.Error("unhandled_store_error", "err", err.Error())
		writeJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "code": "INTERNAL_ERROR", "error": "Não foi possível concluir a operação. Tente novamente em instantes."})
	}
}

// ============================================================================
// 3.1 Health, Me & Global Main Admin Handlers
// ============================================================================

func (a *API) handleHealth(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":          true,
		"engine":      "go-1.26",
		"db_driver":   a.store.Driver(),
		"sse_clients": a.hub.ClientCount(),
	})
}

func (a *API) handleAuthConfig(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":               true,
		"auth_mode":        a.authMode,
		"google_client_id": a.getGoogleClientID(),
	})
}

func (a *API) handleMe(w http.ResponseWriter, r *http.Request) {
	u := currentUser(r)
	dir, err := a.store.ListUsers(r.Context(), false)
	if err != nil {
		mapStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"user":             u,
		"users_directory":  dir,
		"google_client_id": a.getGoogleClientID(),
		"auth_mode":        a.authMode,
	})
}

func (a *API) handleAdminListUsers(w http.ResponseWriter, r *http.Request) {
	users, err := a.store.ListUsers(r.Context(), false)
	if err != nil {
		mapStoreError(w, err)
		return
	}
	memberships, err := a.store.ListAllSpaceMemberships(r.Context())
	if err != nil {
		mapStoreError(w, err)
		return
	}
	areas, err := a.store.ListOrgAreas(r.Context())
	if err != nil {
		mapStoreError(w, err)
		return
	}
	groups, err := a.store.ListOrgGroups(r.Context())
	if err != nil {
		mapStoreError(w, err)
		return
	}
	audit, err := a.store.ListAuditLog(r.Context(), 100)
	if err != nil {
		mapStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"users":       users,
		"memberships": memberships,
		"areas":       areas,
		"groups":      groups,
		"audit_log":   audit,
	})
}

func (a *API) handleAdminCreateUser(w http.ResponseWriter, r *http.Request) {
	actor := currentUser(r)
	var req struct {
		Name     string `json:"name"`
		Email    string `json:"email"`
		Initials string `json:"initials"`
		Area     string `json:"area"`
		Role     string `json:"role"`
		Password string `json:"password"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "JSON inválido"})
		return
	}
	created, err := a.store.CreateUser(r.Context(), actor, req.Name, req.Email, req.Initials, req.Area, req.Role, req.Password)
	if err != nil {
		mapStoreError(w, err)
		return
	}
	writeEnvelope(w, http.StatusCreated, created, "user", map[string]any{"ok": true})
}

func (a *API) handleAdminUpdateUser(w http.ResponseWriter, r *http.Request) {
	actor := currentUser(r)
	targetID := r.PathValue("id")
	var req struct {
		Role   *string `json:"role"`
		Active *bool   `json:"active"`
		Area   *string `json:"area"`
		Name   *string `json:"name"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "JSON inválido"})
		return
	}
	updated, err := a.store.UpdateUserAdmin(r.Context(), actor, targetID, req.Role, req.Active, req.Area, req.Name)
	if err != nil {
		mapStoreError(w, err)
		return
	}
	writeEnvelope(w, http.StatusOK, updated, "user", map[string]any{"ok": true})
}

func (a *API) handleAdminDeleteUser(w http.ResponseWriter, r *http.Request) {
	actor := currentUser(r)
	targetID := r.PathValue("id")
	if err := a.store.DeleteUserAdmin(r.Context(), actor, targetID); err != nil {
		mapStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "deactivated_id": targetID})
}

func (a *API) handleAdminSyncWorkspace(w http.ResponseWriter, r *http.Request) {
	actor := currentUser(r)
	payload, err := a.ia.FetchWorkspaceDirectory(r.Context())
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	created, updated, err := a.store.UpsertWorkspaceDirectoryUsers(r.Context(), actor, payload.Users, payload.Source, a.nowFn())
	if err != nil {
		mapStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":              true,
		"source":          payload.Source,
		"bytes_processed": payload.BytesProcessed,
		"total_fetched":   len(payload.Users),
		"created":         created,
		"updated":         updated,
	})
}

func (a *API) handleAdminListAreas(w http.ResponseWriter, r *http.Request) {
	areas, err := a.store.ListOrgAreas(r.Context())
	if err != nil {
		mapStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"areas": areas})
}

func (a *API) handleAdminCreateArea(w http.ResponseWriter, r *http.Request) {
	actor := currentUser(r)
	var req struct {
		Name        string `json:"name"`
		Description string `json:"description"`
		Color       string `json:"color"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "JSON inválido"})
		return
	}
	created, err := a.store.CreateOrgArea(r.Context(), actor, req.Name, req.Description, req.Color)
	if err != nil {
		mapStoreError(w, err)
		return
	}
	writeEnvelope(w, http.StatusCreated, created, "area", map[string]any{"ok": true})
}

func (a *API) handleAdminUpdateArea(w http.ResponseWriter, r *http.Request) {
	actor := currentUser(r)
	areaID := r.PathValue("areaId")
	var req struct {
		Name        *string `json:"name"`
		Description *string `json:"description"`
		Color       *string `json:"color"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "JSON inválido"})
		return
	}
	updated, err := a.store.UpdateOrgArea(r.Context(), actor, areaID, req.Name, req.Description, req.Color)
	if err != nil {
		mapStoreError(w, err)
		return
	}
	writeEnvelope(w, http.StatusOK, updated, "area", map[string]any{"ok": true})
}

func (a *API) handleAdminDeleteArea(w http.ResponseWriter, r *http.Request) {
	actor := currentUser(r)
	areaID := r.PathValue("areaId")
	migrated, err := a.store.DeleteOrgArea(r.Context(), actor, areaID)
	if err != nil {
		mapStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "deleted_id": areaID, "migrated_users": migrated})
}

func (a *API) handleAdminAssignArea(w http.ResponseWriter, r *http.Request) {
	actor := currentUser(r)
	areaID := r.PathValue("areaId")
	var req struct {
		UserIDs []string `json:"user_ids"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "JSON inválido"})
		return
	}
	updated, err := a.store.AssignUsersToArea(r.Context(), actor, areaID, req.UserIDs)
	if err != nil {
		mapStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "updated_users": updated})
}

func (a *API) handleAdminListGroups(w http.ResponseWriter, r *http.Request) {
	groups, err := a.store.ListOrgGroups(r.Context())
	if err != nil {
		mapStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"groups": groups})
}

func (a *API) handleAdminCreateGroup(w http.ResponseWriter, r *http.Request) {
	actor := currentUser(r)
	var req struct {
		Name        string   `json:"name"`
		Description string   `json:"description"`
		Color       string   `json:"color"`
		UserIDs     []string `json:"user_ids"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "JSON inválido"})
		return
	}
	created, err := a.store.CreateOrgGroup(r.Context(), actor, req.Name, req.Description, req.Color, req.UserIDs)
	if err != nil {
		mapStoreError(w, err)
		return
	}
	writeEnvelope(w, http.StatusCreated, created, "group", map[string]any{"ok": true})
}

func (a *API) handleAdminUpdateGroup(w http.ResponseWriter, r *http.Request) {
	actor := currentUser(r)
	groupID := r.PathValue("groupId")
	var req struct {
		Name        *string `json:"name"`
		Description *string `json:"description"`
		Color       *string `json:"color"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "JSON inválido"})
		return
	}
	updated, err := a.store.UpdateOrgGroup(r.Context(), actor, groupID, req.Name, req.Description, req.Color)
	if err != nil {
		mapStoreError(w, err)
		return
	}
	writeEnvelope(w, http.StatusOK, updated, "group", map[string]any{"ok": true})
}

func (a *API) handleAdminDeleteGroup(w http.ResponseWriter, r *http.Request) {
	actor := currentUser(r)
	groupID := r.PathValue("groupId")
	if err := a.store.DeleteOrgGroup(r.Context(), actor, groupID); err != nil {
		mapStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "deleted_id": groupID})
}

func (a *API) handleAdminSetGroupMembers(w http.ResponseWriter, r *http.Request) {
	actor := currentUser(r)
	groupID := r.PathValue("groupId")
	var req struct {
		UserIDs []string `json:"user_ids"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "JSON inválido"})
		return
	}
	updated, err := a.store.SetOrgGroupMembers(r.Context(), actor, groupID, req.UserIDs)
	if err != nil {
		mapStoreError(w, err)
		return
	}
	writeEnvelope(w, http.StatusOK, updated, "group", map[string]any{"ok": true})
}

func (a *API) handleAdminGrantGroupSpace(w http.ResponseWriter, r *http.Request) {
	actor := currentUser(r)
	groupID := r.PathValue("groupId")
	var req struct {
		SpaceKey  string `json:"space_key"`
		SpaceRole string `json:"space_role"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "JSON inválido"})
		return
	}
	granted, err := a.store.GrantOrgGroupToSpace(r.Context(), actor, groupID, req.SpaceKey, req.SpaceRole)
	if err != nil {
		mapStoreError(w, err)
		return
	}
	a.hub.Broadcast(sse.Event{Type: "schema_updated", SpaceKey: strings.ToUpper(strings.TrimSpace(req.SpaceKey))})
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "granted_count": granted})
}

// ============================================================================
// 3.2 Spaces & Space Memberships Handlers
// ============================================================================

func (a *API) handleListSpaces(w http.ResponseWriter, r *http.Request) {
	u := currentUser(r)
	spaces, err := a.store.ListSpacesForUser(r.Context(), u)
	if err != nil {
		mapStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"spaces": spaces})
}

func (a *API) handleCreateSpace(w http.ResponseWriter, r *http.Request) {
	actor := currentUser(r)
	var req struct {
		Key          string                    `json:"key"`
		Name         string                    `json:"name"`
		Description  string                    `json:"description"`
		OwnerEmail   string                    `json:"owner_email"`
		OwnerName    string                    `json:"owner_name"`
		ExtraMembers []models.SpaceMemberInput `json:"extra_members"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "JSON inválido"})
		return
	}
	created, err := a.store.CreateSpace(r.Context(), actor, req.Key, req.Name, req.Description, req.OwnerEmail, req.OwnerName, req.ExtraMembers...)
	if err != nil {
		mapStoreError(w, err)
		return
	}
	a.hub.Broadcast(sse.Event{Type: "schema_updated", SpaceKey: created.Key})
	writeEnvelope(w, http.StatusCreated, created, "space", map[string]any{"ok": true})
}

func (a *API) handleDeleteSpace(w http.ResponseWriter, r *http.Request) {
	actor := currentUser(r)
	spaceKey := r.PathValue("spaceKey")
	if err := a.store.DeleteSpace(r.Context(), actor, spaceKey); err != nil {
		mapStoreError(w, err)
		return
	}
	upperKey := strings.ToUpper(strings.TrimSpace(spaceKey))
	a.hub.Broadcast(sse.Event{Type: "schema_updated", SpaceKey: upperKey})
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "deleted_key": upperKey})
}

func (a *API) handleListSpaceMembers(w http.ResponseWriter, r *http.Request) {
	spaceKey := r.PathValue("spaceKey")
	myRole := currentSpaceRole(r)
	canonicalKey, mainAdmins, members, err := a.store.ListSpaceMembers(r.Context(), spaceKey)
	if err != nil {
		mapStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"space_key":   canonicalKey,
		"my_role":     myRole,
		"main_admins": mainAdmins,
		"members":     members,
	})
}

func (a *API) handleAddSpaceMember(w http.ResponseWriter, r *http.Request) {
	actor := currentUser(r)
	spaceKey := r.PathValue("spaceKey")
	var req struct {
		Email     string `json:"email"`
		Name      string `json:"name"`
		Area      string `json:"area"`
		SpaceRole string `json:"space_role"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "JSON inválido"})
		return
	}
	member, allMembers, err := a.store.UpsertSpaceMember(r.Context(), actor, spaceKey, req.Email, req.Name, req.Area, req.SpaceRole)
	if err != nil {
		mapStoreError(w, err)
		return
	}
	a.hub.Broadcast(sse.Event{Type: "schema_updated", SpaceKey: member.SpaceKey})
	writeEnvelope(w, http.StatusCreated, member, "member", map[string]any{"ok": true, "members": allMembers})
}

func (a *API) handleUpdateSpaceMember(w http.ResponseWriter, r *http.Request) {
	actor := currentUser(r)
	spaceKey := r.PathValue("spaceKey")
	memberID := r.PathValue("memberId")
	var req struct {
		SpaceRole string `json:"space_role"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "JSON inválido"})
		return
	}
	updated, allMembers, err := a.store.UpdateSpaceMemberRole(r.Context(), actor, spaceKey, memberID, req.SpaceRole)
	if err != nil {
		mapStoreError(w, err)
		return
	}
	a.hub.Broadcast(sse.Event{Type: "schema_updated", SpaceKey: strings.ToUpper(spaceKey)})
	writeEnvelope(w, http.StatusOK, updated, "member", map[string]any{"ok": true, "members": allMembers})
}

func (a *API) handleDeleteSpaceMember(w http.ResponseWriter, r *http.Request) {
	actor := currentUser(r)
	spaceKey := r.PathValue("spaceKey")
	memberID := r.PathValue("memberId")
	deletedID, allMembers, err := a.store.RemoveSpaceMember(r.Context(), actor, spaceKey, memberID)
	if err != nil {
		mapStoreError(w, err)
		return
	}
	a.hub.Broadcast(sse.Event{Type: "schema_updated", SpaceKey: strings.ToUpper(spaceKey)})
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "deleted_id": deletedID, "members": allMembers})
}

// ============================================================================
// 3.3 Space Schema & No-Code Customization Handlers (Statuses, Priorities, Custom Fields)
// ============================================================================

func (a *API) handleGetSpaceSchema(w http.ResponseWriter, r *http.Request) {
	spaceKey := r.PathValue("spaceKey")
	myRole := currentSpaceRole(r)
	schema, err := a.store.GetSpaceSchemaForRole(r.Context(), spaceKey, myRole)
	if err != nil {
		mapStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, schema)
}

func (a *API) handleCreateStatus(w http.ResponseWriter, r *http.Request) {
	spaceKey := r.PathValue("spaceKey")
	var req models.StatusDef
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "JSON inválido"})
		return
	}
	created, all, err := a.store.CreateStatus(r.Context(), spaceKey, req)
	if err != nil {
		mapStoreError(w, err)
		return
	}
	a.hub.Broadcast(sse.Event{Type: "schema_updated", SpaceKey: strings.ToUpper(spaceKey)})
	writeEnvelope(w, http.StatusCreated, created, "status", map[string]any{"ok": true, "statuses": all})
}

func (a *API) handleReorderStatuses(w http.ResponseWriter, r *http.Request) {
	spaceKey := r.PathValue("spaceKey")
	var req struct {
		OrderedIDs []string `json:"ordered_ids"`
		IDs        []string `json:"ids"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "JSON inválido"})
		return
	}
	ids := req.OrderedIDs
	if len(ids) == 0 {
		ids = req.IDs
	}
	statuses, err := a.store.ReorderStatuses(r.Context(), spaceKey, ids)
	if err != nil {
		mapStoreError(w, err)
		return
	}
	a.hub.Broadcast(sse.Event{Type: "schema_updated", SpaceKey: strings.ToUpper(spaceKey)})
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "statuses": statuses})
}

func (a *API) handleUpdateStatus(w http.ResponseWriter, r *http.Request) {
	spaceKey := r.PathValue("spaceKey")
	statusID := r.PathValue("statusId")
	if statusID == "reorder" {
		a.handleReorderStatuses(w, r)
		return
	}
	var req struct {
		Label        *string `json:"label"`
		Color        *string `json:"color"`
		SLABehavior  *string `json:"sla_behavior"`
		RequiresNote *bool   `json:"requires_note"`
		WIPLimit     *int    `json:"wip_limit"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "JSON inválido"})
		return
	}
	updated, all, err := a.store.UpdateStatus(r.Context(), spaceKey, statusID, req.Label, req.Color, req.SLABehavior, req.RequiresNote, req.WIPLimit)
	if err != nil {
		mapStoreError(w, err)
		return
	}
	a.hub.Broadcast(sse.Event{Type: "schema_updated", SpaceKey: strings.ToUpper(spaceKey)})
	writeEnvelope(w, http.StatusOK, updated, "status", map[string]any{"ok": true, "statuses": all})
}

func (a *API) handleDeleteStatus(w http.ResponseWriter, r *http.Request) {
	spaceKey := r.PathValue("spaceKey")
	statusID := r.PathValue("statusId")
	deletedID, migratedTo, migratedCount, remaining, err := a.store.DeleteStatus(r.Context(), spaceKey, statusID, a.nowFn())
	if err != nil {
		mapStoreError(w, err)
		return
	}
	upperKey := strings.ToUpper(spaceKey)
	a.hub.Broadcast(sse.Event{Type: "schema_updated", SpaceKey: upperKey})
	if migratedCount > 0 {
		a.hub.Broadcast(sse.Event{Type: "item_updated", SpaceKey: upperKey})
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":             true,
		"deleted_id":     deletedID,
		"migrated_to":    migratedTo,
		"migrated_count": migratedCount,
		"statuses":       remaining,
	})
}

func (a *API) handleCreatePriority(w http.ResponseWriter, r *http.Request) {
	spaceKey := r.PathValue("spaceKey")
	var req models.PriorityDef
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "JSON inválido"})
		return
	}
	created, all, err := a.store.CreatePriority(r.Context(), spaceKey, req)
	if err != nil {
		mapStoreError(w, err)
		return
	}
	a.hub.Broadcast(sse.Event{Type: "schema_updated", SpaceKey: strings.ToUpper(spaceKey)})
	writeEnvelope(w, http.StatusCreated, created, "priority", map[string]any{"ok": true, "priorities": all})
}

func (a *API) handleReorderPriorities(w http.ResponseWriter, r *http.Request) {
	spaceKey := r.PathValue("spaceKey")
	var req struct {
		OrderedIDs []string `json:"ordered_ids"`
		IDs        []string `json:"ids"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "JSON inválido"})
		return
	}
	ids := req.OrderedIDs
	if len(ids) == 0 {
		ids = req.IDs
	}
	priorities, err := a.store.ReorderPriorities(r.Context(), spaceKey, ids)
	if err != nil {
		mapStoreError(w, err)
		return
	}
	a.hub.Broadcast(sse.Event{Type: "schema_updated", SpaceKey: strings.ToUpper(spaceKey)})
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "priorities": priorities})
}

func (a *API) handleUpdatePriority(w http.ResponseWriter, r *http.Request) {
	spaceKey := r.PathValue("spaceKey")
	priorityID := r.PathValue("priorityId")
	if priorityID == "reorder" {
		a.handleReorderPriorities(w, r)
		return
	}
	var req struct {
		Label    *string `json:"label"`
		Color    *string `json:"color"`
		Position *int    `json:"position"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "JSON inválido"})
		return
	}
	updated, all, err := a.store.UpdatePriority(r.Context(), spaceKey, priorityID, req.Label, req.Color, req.Position)
	if err != nil {
		mapStoreError(w, err)
		return
	}
	a.hub.Broadcast(sse.Event{Type: "schema_updated", SpaceKey: strings.ToUpper(spaceKey)})
	writeEnvelope(w, http.StatusOK, updated, "priority", map[string]any{"ok": true, "priorities": all})
}

func (a *API) handleDeletePriority(w http.ResponseWriter, r *http.Request) {
	spaceKey := r.PathValue("spaceKey")
	priorityID := r.PathValue("priorityId")
	deletedID, migratedTo, migratedCount, remaining, err := a.store.DeletePriority(r.Context(), spaceKey, priorityID, a.nowFn())
	if err != nil {
		mapStoreError(w, err)
		return
	}
	upperKey := strings.ToUpper(spaceKey)
	a.hub.Broadcast(sse.Event{Type: "schema_updated", SpaceKey: upperKey})
	if migratedCount > 0 {
		a.hub.Broadcast(sse.Event{Type: "item_updated", SpaceKey: upperKey})
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":             true,
		"deleted_id":     deletedID,
		"migrated_to":    migratedTo,
		"migrated_count": migratedCount,
		"priorities":     remaining,
	})
}

func (a *API) handleCreateCustomField(w http.ResponseWriter, r *http.Request) {
	spaceKey := r.PathValue("spaceKey")
	var req struct {
		FieldKey     string   `json:"field_key"`
		Label        string   `json:"label"`
		FieldType    string   `json:"field_type"`
		Required     bool     `json:"required"`
		Options      []string `json:"options"`
		Position     int      `json:"position"`
		ShowInGrid   *bool    `json:"show_in_grid"`
		ShowInTicket *bool    `json:"show_in_ticket"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "JSON inválido"})
		return
	}
	showGrid := true
	if req.ShowInGrid != nil {
		showGrid = *req.ShowInGrid
	}
	showTicket := true
	if req.ShowInTicket != nil {
		showTicket = *req.ShowInTicket
	}
	cf := models.CustomFieldDef{
		FieldKey:     req.FieldKey,
		Label:        req.Label,
		FieldType:    req.FieldType,
		Required:     req.Required,
		Options:      req.Options,
		Position:     req.Position,
		ShowInGrid:   showGrid,
		ShowInTicket: showTicket,
	}
	created, all, err := a.store.CreateCustomField(r.Context(), spaceKey, cf)
	if err != nil {
		mapStoreError(w, err)
		return
	}
	a.hub.Broadcast(sse.Event{Type: "schema_updated", SpaceKey: strings.ToUpper(spaceKey)})
	writeEnvelope(w, http.StatusCreated, created, "custom_field", map[string]any{"ok": true, "custom_fields": all})
}

func (a *API) handleReorderCustomFields(w http.ResponseWriter, r *http.Request) {
	spaceKey := r.PathValue("spaceKey")
	var req struct {
		OrderedIDs []string `json:"ordered_ids"`
		IDs        []string `json:"ids"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "JSON inválido"})
		return
	}
	ids := req.OrderedIDs
	if len(ids) == 0 {
		ids = req.IDs
	}
	cfields, err := a.store.ReorderCustomFields(r.Context(), spaceKey, ids)
	if err != nil {
		mapStoreError(w, err)
		return
	}
	a.hub.Broadcast(sse.Event{Type: "schema_updated", SpaceKey: strings.ToUpper(spaceKey)})
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "custom_fields": cfields})
}

func (a *API) handleDeleteCustomField(w http.ResponseWriter, r *http.Request) {
	spaceKey := r.PathValue("spaceKey")
	fieldID := r.PathValue("fieldId")
	deletedID, remaining, err := a.store.DeleteCustomField(r.Context(), spaceKey, fieldID)
	if err != nil {
		mapStoreError(w, err)
		return
	}
	a.hub.Broadcast(sse.Event{Type: "schema_updated", SpaceKey: strings.ToUpper(spaceKey)})
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":            true,
		"deleted_id":    deletedID,
		"custom_fields": remaining,
	})
}

// ============================================================================
// 3.4 Work Items Handlers (with Per-Space Role Verification on {itemId})
// ============================================================================

func (a *API) checkItemSpaceAccess(w http.ResponseWriter, r *http.Request, itemID string, minSpaceRole string) (string, string, int, bool) {
	u := currentUser(r)
	realID, spaceKey, err := a.store.ResolveSpaceForItem(r.Context(), itemID)
	if err != nil {
		mapStoreError(w, err)
		return "", "", 0, false
	}
	myRole, rank, roleErr := a.effectiveSpaceRole(r.Context(), u, spaceKey)
	if roleErr != nil {
		mapStoreError(w, roleErr)
		return "", "", 0, false
	}
	if rank < spaceRoleRank(minSpaceRole) {
		writeJSON(w, http.StatusForbidden, map[string]any{
			"ok":                  false,
			"error":               "Acesso negado ao card do espaço " + spaceKey + ": requer permissão '" + minSpaceRole + "'",
			"required_space_role": minSpaceRole,
			"current_space_role":  myRole,
		})
		return "", "", 0, false
	}
	return realID, spaceKey, rank, true
}

func (a *API) handleListSpaceItems(w http.ResponseWriter, r *http.Request) {
	spaceKey := r.PathValue("spaceKey")
	q := r.URL.Query()
	flat, tree, count, totalRollup, err := a.store.ListSpaceItems(
		r.Context(),
		spaceKey,
		q.Get("search"),
		q.Get("assignee_id"),
		q.Get("status"),
		q.Get("area"),
		a.nowFn(),
	)
	if err != nil {
		mapStoreError(w, err)
		return
	}
	if sp, spErr := a.store.GetSpace(r.Context(), spaceKey); spErr == nil && sp != nil {
		for _, it := range flat {
			it.SpaceName = sp.Name
		}
	}
	totalAlerts, resCollisions, overloadAlerts := sla.DetectConflicts(flat)
	sla.SyncConflictsToTree(flat, tree)
	writeJSON(w, http.StatusOK, map[string]any{
		"flat_items":         flat,
		"tree_items":         tree,
		"total_count":        count,
		"total_rollup_hours": totalRollup,
		"conflicts_summary": models.ConflictsSummary{
			TotalAlerts:        totalAlerts,
			ResourceCollisions: resCollisions,
			AssigneeOverloads:  overloadAlerts,
		},
	})
}

func (a *API) handleGetItemDetail(w http.ResponseWriter, r *http.Request) {
	itemID := r.PathValue("itemId")
	realID, _, _, ok := a.checkItemSpaceAccess(w, r, itemID, "user")
	if !ok {
		return
	}
	item, comments, ledger, subtasks, err := a.store.GetItemDetail(r.Context(), realID, a.nowFn())
	if err != nil {
		mapStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"item":     item,
		"comments": comments,
		"ledger":   ledger,
		"subtasks": subtasks,
	})
}

func (a *API) handleCreateWorkItem(w http.ResponseWriter, r *http.Request) {
	actor := currentUser(r)
	spaceKey := r.PathValue("spaceKey")

	var req struct {
		ParentID       *string        `json:"parent_id"`
		ItemType       string         `json:"item_type"`
		Title          string         `json:"title"`
		Description    string         `json:"description"`
		Area           string         `json:"area"`
		AssigneeID     string         `json:"assignee_id"`
		Status         string         `json:"status"`
		Priority       string         `json:"priority"`
		Lexorank       *float64       `json:"lexorank"`
		StartDate      string         `json:"start_date"`
		DueDate        string         `json:"due_date"`
		EstimatedHours float64        `json:"estimated_hours"`
		DirectHours    float64        `json:"direct_hours"`
		SLATargetHours float64        `json:"sla_target_hours"`
		BlockedReason  string         `json:"blocked_reason"`
		Note           string         `json:"note"`
		CustomValues   map[string]any `json:"custom_values"`
		Dependencies   []string       `json:"dependencies"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "JSON inválido"})
		return
	}

	now := a.nowFn()
	startDate := strings.TrimSpace(req.StartDate)
	if startDate == "" {
		startDate = now.In(sla.BRTLocation()).Format("2006-01-02")
	}

	created, err := a.store.CreateWorkItem(r.Context(), actor, spaceKey, db.CreateItemParams{
		ParentID:       req.ParentID,
		ItemType:       req.ItemType,
		Title:          req.Title,
		Description:    req.Description,
		Area:           req.Area,
		AssigneeID:     req.AssigneeID,
		Status:         req.Status,
		Priority:       req.Priority,
		Lexorank:       req.Lexorank,
		StartDate:      startDate,
		DueDate:        req.DueDate,
		EstimatedHours: req.EstimatedHours,
		DirectHours:    req.DirectHours,
		SLATargetHours: req.SLATargetHours,
		BlockedReason:  req.BlockedReason,
		Note:           req.Note,
		CustomValues:   req.CustomValues,
		Dependencies:   req.Dependencies,
	}, now)
	if err != nil {
		mapStoreError(w, err)
		return
	}

	a.hub.Broadcast(sse.Event{
		Type:     "item_updated",
		SpaceKey: created.SpaceKey,
		ItemID:   created.ID,
	})
	writeEnvelope(w, http.StatusCreated, created, "item", nil)
}

func (a *API) handleUpdateWorkItem(w http.ResponseWriter, r *http.Request) {
	actor := currentUser(r)
	itemID := r.PathValue("itemId")
	realID, _, _, ok := a.checkItemSpaceAccess(w, r, itemID, "user")
	if !ok {
		return
	}

	var rawMap map[string]json.RawMessage
	if err := json.NewDecoder(r.Body).Decode(&rawMap); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "JSON inválido"})
		return
	}

	var p db.UpdateItemParams
	if raw, exists := rawMap["parent_id"]; exists {
		p.HasParentID = true
		if string(raw) != "null" {
			var pid string
			if err := json.Unmarshal(raw, &pid); err == nil {
				p.ParentID = &pid
			}
		}
	}
	decodeStr := func(key string) *string {
		if raw, ok := rawMap[key]; ok && string(raw) != "null" {
			var v string
			if json.Unmarshal(raw, &v) == nil {
				return &v
			}
		}
		return nil
	}
	decodeFloat := func(key string) *float64 {
		if raw, ok := rawMap[key]; ok && string(raw) != "null" {
			var v float64
			if json.Unmarshal(raw, &v) == nil {
				return &v
			}
		}
		return nil
	}

	p.ItemType = decodeStr("item_type")
	p.Title = decodeStr("title")
	p.Description = decodeStr("description")
	p.Area = decodeStr("area")
	p.AssigneeID = decodeStr("assignee_id")
	p.Status = decodeStr("status")
	p.Priority = decodeStr("priority")
	p.Lexorank = decodeFloat("lexorank")
	p.StartDate = decodeStr("start_date")
	p.DueDate = decodeStr("due_date")
	p.EstimatedHours = decodeFloat("estimated_hours")
	p.DirectHours = decodeFloat("direct_hours")
	p.SLATargetHours = decodeFloat("sla_target_hours")
	p.BlockedReason = decodeStr("blocked_reason")
	p.Note = decodeStr("note")

	if raw, ok := rawMap["custom_values"]; ok && string(raw) != "null" {
		var cv map[string]any
		if json.Unmarshal(raw, &cv) == nil {
			p.CustomValues = cv
		}
	}
	if raw, ok := rawMap["dependencies"]; ok && string(raw) != "null" {
		var deps []string
		if json.Unmarshal(raw, &deps) == nil {
			p.Dependencies = &deps
		}
	}

	updated, err := a.store.UpdateWorkItem(r.Context(), actor, realID, p, a.nowFn())
	if err != nil {
		mapStoreError(w, err)
		return
	}

	var cascaded []sla.GanttCascadeUpdate
	if raw, ok := rawMap["cascade"]; ok && string(raw) == "true" {
		cascaded = a.applyGanttCascade(r.Context(), actor, updated.SpaceKey, updated.ID, updated.StartDate, updated.DueDate)
	}

	a.hub.Broadcast(sse.Event{
		Type:     "item_updated",
		SpaceKey: updated.SpaceKey,
		ItemID:   updated.ID,
	})
	extras := map[string]any(nil)
	if len(cascaded) > 0 {
		extras = map[string]any{"cascaded_items": cascaded}
	}
	writeEnvelope(w, http.StatusOK, updated, "item", extras)
}

func (a *API) handleAddComment(w http.ResponseWriter, r *http.Request) {
	actor := currentUser(r)
	itemID := r.PathValue("itemId")
	realID, _, _, ok := a.checkItemSpaceAccess(w, r, itemID, "user")
	if !ok {
		return
	}
	var req struct {
		Body string `json:"body"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "JSON inválido"})
		return
	}
	comment, spaceKey, err := a.store.AddComment(r.Context(), actor, realID, req.Body, a.nowFn())
	if err != nil {
		mapStoreError(w, err)
		return
	}
	a.hub.Broadcast(sse.Event{
		Type:     "item_updated",
		SpaceKey: spaceKey,
		ItemID:   comment.ItemID,
	})
	writeEnvelope(w, http.StatusCreated, comment, "comment", map[string]any{"ok": true})
}

func (a *API) handleDeleteWorkItem(w http.ResponseWriter, r *http.Request) {
	actor := currentUser(r)
	itemID := r.PathValue("itemId")
	realID, _, _, ok := a.checkItemSpaceAccess(w, r, itemID, "editor")
	if !ok {
		return
	}
	permanent := strings.EqualFold(r.URL.Query().Get("permanent"), "true") || r.URL.Query().Get("permanent") == "1"
	var spaceKey string
	var err error
	if permanent {
		spaceKey, err = a.store.DeleteWorkItemPermanently(r.Context(), realID)
	} else {
		spaceKey, err = a.store.ArchiveWorkItem(r.Context(), actor, realID, a.nowFn())
	}
	if err != nil {
		mapStoreError(w, err)
		return
	}
	a.hub.Broadcast(sse.Event{
		Type:     "item_deleted",
		SpaceKey: spaceKey,
		ItemID:   realID,
	})
	if permanent {
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "deleted_id": realID, "permanent": true})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "archived_id": realID})
}

// ============================================================================
// 3.5 Overview & Layout Handlers
// ============================================================================

func (a *API) handleGetOverview(w http.ResponseWriter, r *http.Request) {
	spaceKey := r.PathValue("spaceKey")
	ov, err := a.store.GetSpaceOverview(r.Context(), spaceKey, a.nowFn())
	if err != nil {
		mapStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, ov)
}

func (a *API) handleUpdateOverviewLayout(w http.ResponseWriter, r *http.Request) {
	spaceKey := r.PathValue("spaceKey")
	var req struct {
		WidgetOrder []string `json:"widget_order"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "JSON inválido"})
		return
	}
	saved, err := a.store.UpdateOverviewLayout(r.Context(), spaceKey, req.WidgetOrder)
	if err != nil {
		mapStoreError(w, err)
		return
	}
	a.hub.Broadcast(sse.Event{Type: "schema_updated", SpaceKey: strings.ToUpper(spaceKey)})
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "widget_order": saved})
}

// ============================================================================
// 3.6 PermaTrack & Copilot Handlers (Filtered Strictly by Accessible Spaces)
// ============================================================================

func (a *API) handleListWorklogs(w http.ResponseWriter, r *http.Request) {
	u := currentUser(r)
	q := r.URL.Query()
	spaceKey := strings.TrimSpace(q.Get("space_key"))
	assigneeID := strings.TrimSpace(q.Get("assignee_id"))

	if spaceKey != "" {
		_, rank, err := a.effectiveSpaceRole(r.Context(), u, spaceKey)
		if err != nil {
			mapStoreError(w, err)
			return
		}
		if rank < 1 {
			writeJSON(w, http.StatusForbidden, map[string]any{
				"ok":    false,
				"error": "Acesso negado ao espaço '" + strings.ToUpper(spaceKey) + "' (403)",
			})
			return
		}
		worklogs, summary, err := a.store.ListWorklogsForSpaces(r.Context(), []string{spaceKey}, spaceKey, assigneeID)
		if err != nil {
			mapStoreError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"worklogs": worklogs,
			"summary":  summary,
		})
		return
	}

	if models.IsMainAdminEmail(u.Email) {
		worklogs, summary, err := a.store.ListWorklogsForSpaces(r.Context(), nil, "", assigneeID)
		if err != nil {
			mapStoreError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"worklogs": worklogs,
			"summary":  summary,
		})
		return
	}

	spaces, err := a.store.ListSpacesForUser(r.Context(), u)
	if err != nil {
		mapStoreError(w, err)
		return
	}
	allowedKeys := make([]string, 0, len(spaces))
	for _, sp := range spaces {
		allowedKeys = append(allowedKeys, sp.Key)
	}
	worklogs, summary, err := a.store.ListWorklogsForSpaces(r.Context(), allowedKeys, "", assigneeID)
	if err != nil {
		mapStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"worklogs": worklogs,
		"summary":  summary,
	})
}

func (a *API) resolveDefaultAccessibleSpace(r *http.Request, actor *models.User, requested string) (string, int, bool) {
	spaceKey := strings.TrimSpace(requested)
	if spaceKey == "" {
		spaces, err := a.store.ListSpacesForUser(r.Context(), actor)
		if err != nil || len(spaces) == 0 {
			return "", 0, false
		}
		spaceKey = spaces[0].Key
	}
	_, rank, err := a.effectiveSpaceRole(r.Context(), actor, spaceKey)
	if err != nil || rank < 1 {
		return spaceKey, 0, false
	}
	return spaceKey, rank, true
}

func (a *API) handleGenerateDrafts(w http.ResponseWriter, r *http.Request) {
	actor := currentUser(r)
	var req struct {
		SpaceKey   string `json:"space_key"`
		AssigneeID string `json:"assignee_id"`
		TargetDate string `json:"target_date"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)

	spaceKey, rank, allowed := a.resolveDefaultAccessibleSpace(r, actor, req.SpaceKey)
	if !allowed {
		writeJSON(w, http.StatusForbidden, map[string]any{
			"ok":    false,
			"error": "Acesso negado (403): usuário não possui vínculo com o espaço solicitado",
		})
		return
	}

	assigneeID := strings.TrimSpace(req.AssigneeID)
	if assigneeID == "" {
		assigneeID = actor.ID
	}
	// Users with space_role 'user' or 'editor' (rank < 3) can only generate drafts for themselves
	if rank < spaceRoleRank("space_admin") && assigneeID != actor.ID {
		writeJSON(w, http.StatusForbidden, map[string]any{
			"ok":    false,
			"error": "Colaboradores com perfil 'user' ou 'editor' só podem gerar rascunhos para o próprio usuário",
		})
		return
	}

	now := a.nowFn()
	targetDate := strings.TrimSpace(req.TargetDate)
	if targetDate == "" {
		targetDate = now.In(sla.BRTLocation()).Format("2006-01-02")
	}

	targetUser, err := a.store.GetUserByID(r.Context(), assigneeID)
	if err != nil {
		mapStoreError(w, err)
		return
	}

	candidates, err := a.store.ExtractCandidatesForDate(r.Context(), spaceKey, assigneeID, targetDate, now)
	if err != nil {
		mapStoreError(w, err)
		return
	}

	toSave := make([]models.Worklog, len(candidates))
	sources := make([]string, len(candidates))
	totalAlloc := 0.0
	for _, cand := range candidates {
		totalAlloc += cand.SuggestedHours
	}

	sem := make(chan struct{}, 5)
	var wg sync.WaitGroup
	for i, cand := range candidates {
		wg.Add(1)
		go func(idx int, c db.WorklogCandidate) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()

			just, src := a.ia.JustifyWorklog(r.Context(), c, targetUser, targetDate)
			sources[idx] = src
			toSave[idx] = models.Worklog{
				SpaceKey:            c.Item.SpaceKey,
				ItemID:              c.Item.ID,
				AssigneeID:          assigneeID,
				WorkDate:            targetDate,
				ActiveBusinessMins:  c.ActiveBusinessMins,
				BlockedBusinessMins: c.BlockedBusinessMins,
				SuggestedHours:      c.SuggestedHours,
				AllocatedHours:      c.SuggestedHours,
				SLAStatus:           c.Item.SLAStatus,
				AIJustification:     just,
				FinalJustification:  just,
				ApprovalStatus:      "draft",
			}
		}(i, cand)
	}
	wg.Wait()

	iaSource := "n0-deterministic-fallback"
	for _, src := range sources {
		if src == "ia-permatrack" {
			iaSource = src
			break
		}
	}

	saved, err := a.store.UpsertDraftWorklogs(r.Context(), toSave, now)
	if err != nil {
		mapStoreError(w, err)
		return
	}

	a.hub.Broadcast(sse.Event{
		Type:     "worklog_updated",
		SpaceKey: strings.ToUpper(spaceKey),
	})

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":                    true,
		"drafts":                saved,
		"worklogs":              saved,
		"total_allocated_hours": sla.Round1(totalAlloc),
		"target_date":           targetDate,
		"ia_source":             iaSource,
	})
}

func (a *API) handleUpdateWorklog(w http.ResponseWriter, r *http.Request) {
	actor := currentUser(r)
	worklogID := r.PathValue("worklogId")

	existing, err := a.store.GetWorklogByID(r.Context(), worklogID)
	if err != nil {
		mapStoreError(w, err)
		return
	}

	_, rank, roleErr := a.effectiveSpaceRole(r.Context(), actor, existing.SpaceKey)
	if roleErr != nil {
		mapStoreError(w, roleErr)
		return
	}
	if rank < 1 {
		writeJSON(w, http.StatusForbidden, map[string]any{
			"ok":    false,
			"error": "Acesso negado ao apontamento do espaço " + existing.SpaceKey + " (403)",
		})
		return
	}

	var req struct {
		AllocatedHours     *float64 `json:"allocated_hours"`
		FinalJustification *string  `json:"final_justification"`
		ApprovalStatus     *string  `json:"approval_status"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "JSON inválido"})
		return
	}

	// Enforce strict per-space IAM on worklog confirmation vs manager (space_admin+) approval
	if rank < spaceRoleRank("space_admin") {
		if existing.AssigneeID != actor.ID {
			writeJSON(w, http.StatusForbidden, map[string]any{
				"ok":    false,
				"error": "Acesso negado (403): apenas o próprio colaborador ou um Admin do Espaço pode editar este apontamento",
			})
			return
		}
		if req.ApprovalStatus != nil && *req.ApprovalStatus == "approved_by_manager" {
			writeJSON(w, http.StatusForbidden, map[string]any{
				"ok":    false,
				"error": "Acesso negado (403): aprovação gerencial ('approved_by_manager') requer perfil 'space_admin' ou 'main_admin' no espaço",
			})
			return
		}
	}

	updated, err := a.store.UpdateWorklog(r.Context(), actor, worklogID, req.AllocatedHours, req.FinalJustification, req.ApprovalStatus, a.nowFn())
	if err != nil {
		mapStoreError(w, err)
		return
	}

	a.hub.Broadcast(sse.Event{
		Type:      "worklog_updated",
		SpaceKey:  updated.SpaceKey,
		WorklogID: updated.ID,
		ItemID:    updated.ItemID,
	})
	a.hub.Broadcast(sse.Event{
		Type:     "item_updated",
		SpaceKey: updated.SpaceKey,
		ItemID:   updated.ItemID,
	})

	writeEnvelope(w, http.StatusOK, updated, "worklog", map[string]any{"ok": true})
}

func (a *API) handleCopilotAsk(w http.ResponseWriter, r *http.Request) {
	actor := currentUser(r)
	var req struct {
		SpaceKey string `json:"space_key"`
		Question string `json:"question"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "JSON inválido"})
		return
	}
	spaceKey, _, allowed := a.resolveDefaultAccessibleSpace(r, actor, req.SpaceKey)
	if !allowed {
		writeJSON(w, http.StatusForbidden, map[string]any{
			"ok":    false,
			"error": "Acesso negado ao espaço solicitado (403)",
		})
		return
	}
	question := strings.TrimSpace(req.Question)
	if question == "" {
		writeJSON(w, http.StatusUnprocessableEntity, map[string]any{"ok": false, "error": "A pergunta (question) é obrigatória"})
		return
	}

	now := a.nowFn()
	flat, _, _, _, err := a.store.ListSpaceItems(r.Context(), spaceKey, "", "", "", "", now)
	if err != nil {
		mapStoreError(w, err)
		return
	}
	overview, _ := a.store.GetSpaceOverview(r.Context(), spaceKey, now)
	users, _ := a.store.ListUsers(r.Context(), true)
	orgAreas, _ := a.store.ListOrgAreas(r.Context())
	areaNames := make([]string, 0, len(orgAreas))
	for _, ar := range orgAreas {
		areaNames = append(areaNames, ar.Name)
	}

	ans := a.ia.CopilotActions(r.Context(), strings.ToUpper(spaceKey), question, flat, overview, users, areaNames)
	writeJSON(w, http.StatusOK, ans)
}

func (a *API) handleEvents(w http.ResponseWriter, r *http.Request) {
	u := currentUser(r)
	spaces, err := a.store.ListSpacesForUser(r.Context(), u)
	allowed := make(map[string]bool, len(spaces))
	if err == nil {
		for _, sp := range spaces {
			allowed[strings.ToUpper(strings.TrimSpace(sp.Key))] = true
		}
	}
	canAccess := func(spaceKey string) bool {
		role, rErr := a.store.GetEffectiveSpaceRole(context.Background(), u, spaceKey)
		return rErr == nil && role != ""
	}
	a.hub.ServeHTTPForUser(w, r, u.ID, u.IsMainAdmin, allowed, canAccess)
}

func (a *API) handleAIPlanEpic(w http.ResponseWriter, r *http.Request) {
	spaceKey := strings.ToUpper(strings.TrimSpace(r.PathValue("spaceKey")))
	var req struct {
		Title          string  `json:"title"`
		Description    string  `json:"description"`
		Area           string  `json:"area"`
		EstimatedHours float64 `json:"estimated_hours"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "JSON inválido"})
		return
	}
	title := strings.TrimSpace(req.Title)
	if title == "" {
		writeJSON(w, http.StatusUnprocessableEntity, map[string]any{"ok": false, "error": "title é obrigatório"})
		return
	}
	area := strings.TrimSpace(req.Area)
	if area == "" {
		if actor := currentUser(r); actor != nil && actor.Area != "" {
			area = actor.Area
		} else {
			area = "Dados & IA"
		}
	}
	plan := a.ia.PlanEpicWBS(r.Context(), spaceKey, title, strings.TrimSpace(req.Description), area, req.EstimatedHours)
	a.logger.Info("ai_plan_epic", "space_key", spaceKey, "ia_source", plan.IASource, "tasks_count", len(plan.Tasks))
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":        true,
		"plan":      plan,
		"ia_source": plan.IASource,
	})
}

func (a *API) handleGetSLARisk(w http.ResponseWriter, r *http.Request) {
	spaceKey := strings.ToUpper(strings.TrimSpace(r.PathValue("spaceKey")))
	flat, _, _, _, err := a.store.ListSpaceItems(r.Context(), spaceKey, "", "", "", "", a.nowFn())
	if err != nil {
		mapStoreError(w, err)
		return
	}
	risk := a.ia.PredictSLARisk(r.Context(), spaceKey, flat)
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":          true,
		"space_key":   spaceKey,
		"predictions": risk.Items,
		"ia_source":   risk.IASource,
		"latency_ms":  risk.LatencyMs,
	})
}

func (a *API) applyGanttCascade(ctx context.Context, actor *models.User, spaceKey, rootID, newStart, newDue string) []sla.GanttCascadeUpdate {
	now := a.nowFn()
	flat, _, _, _, err := a.store.ListSpaceItems(ctx, spaceKey, "", "", "", "", now)
	if err != nil {
		return nil
	}
	updates := sla.CascadeGanttDates(flat, rootID, newStart, newDue)
	applied := make([]sla.GanttCascadeUpdate, 0, len(updates))
	for _, upd := range updates {
		sd := upd.StartDate
		dd := upd.DueDate
		if _, err := a.store.UpdateWorkItem(ctx, actor, upd.ItemID, db.UpdateItemParams{
			StartDate: &sd,
			DueDate:   &dd,
		}, now); err == nil {
			applied = append(applied, upd)
		}
	}
	return applied
}

func (a *API) handleGanttCascade(w http.ResponseWriter, r *http.Request) {
	actor := currentUser(r)
	spaceKey := strings.ToUpper(strings.TrimSpace(r.PathValue("spaceKey")))
	var req struct {
		RootItemID string `json:"root_item_id"`
		StartDate  string `json:"start_date"`
		DueDate    string `json:"due_date"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "JSON inválido"})
		return
	}
	rootID := strings.TrimSpace(req.RootItemID)
	if rootID == "" {
		writeJSON(w, http.StatusUnprocessableEntity, map[string]any{"ok": false, "error": "root_item_id é obrigatório"})
		return
	}
	now := a.nowFn()
	if strings.TrimSpace(req.StartDate) != "" || strings.TrimSpace(req.DueDate) != "" {
		var p db.UpdateItemParams
		if s := strings.TrimSpace(req.StartDate); s != "" {
			p.StartDate = &s
		}
		if d := strings.TrimSpace(req.DueDate); d != "" {
			p.DueDate = &d
		}
		if _, err := a.store.UpdateWorkItem(r.Context(), actor, rootID, p, now); err != nil {
			mapStoreError(w, err)
			return
		}
	}
	applied := a.applyGanttCascade(r.Context(), actor, spaceKey, rootID, strings.TrimSpace(req.StartDate), strings.TrimSpace(req.DueDate))
	a.hub.Broadcast(sse.Event{
		Type:     "item_updated",
		SpaceKey: spaceKey,
		ItemID:   rootID,
	})
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":             true,
		"space_key":      spaceKey,
		"cascaded_items": applied,
		"count":          len(applied),
	})
}
