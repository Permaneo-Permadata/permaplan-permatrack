package handlers

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/permaneo/permaplan-api/internal/db"
	"github.com/permaneo/permaplan-api/internal/models"
)

type ctxKey string

const (
	userCtxKey      ctxKey = "auth_user"
	spaceRoleCtxKey ctxKey = "auth_space_role"
)

const sessionCookieName = "permaplan_session"

func spaceRoleRank(role string) int {
	switch role {
	case "main_admin":
		return 4
	case "space_admin":
		return 3
	case "editor":
		return 2
	case "user":
		return 1
	default:
		return 0
	}
}

func generateSessionToken() string {
	b := make([]byte, 32)
	_, _ = rand.Read(b)
	return "pms_" + hex.EncodeToString(b)
}

func currentUser(r *http.Request) *models.User {
	u, _ := r.Context().Value(userCtxKey).(*models.User)
	return u
}

func currentSpaceRole(r *http.Request) string {
	role, _ := r.Context().Value(spaceRoleCtxKey).(string)
	return role
}

func (a *API) getGoogleClientID() string {
	if strings.TrimSpace(a.googleClientID) != "" {
		return strings.TrimSpace(a.googleClientID)
	}
	if cid := strings.TrimSpace(os.Getenv("GOOGLE_CLIENT_ID")); cid != "" {
		return cid
	}
	return strings.TrimSpace(os.Getenv("GOOGLE_OAUTH_CLIENT_ID"))
}

func (a *API) isAllowedGoogleEmail(ctx context.Context, email string) bool {
	email = models.NormalizeEmail(email)
	at := strings.LastIndexByte(email, '@')
	if at <= 0 || at == len(email)-1 {
		return false
	}
	if models.IsMainAdminEmail(email) {
		return true
	}
	domain := email[at+1:]
	allowed := map[string]bool{
		"grupopermaneo.com.br": true,
	}
	for _, d := range a.allowedDomains {
		clean := strings.TrimPrefix(strings.ToLower(strings.TrimSpace(d)), "@")
		if clean != "" {
			allowed[clean] = true
		}
	}
	if rawEnv := strings.TrimSpace(os.Getenv("ALLOWED_GOOGLE_DOMAINS")); rawEnv != "" {
		for _, d := range strings.Split(rawEnv, ",") {
			clean := strings.TrimPrefix(strings.ToLower(strings.TrimSpace(d)), "@")
			if clean != "" {
				allowed[clean] = true
			}
		}
	}
	if allowed[domain] {
		return true
	}
	hasDelegation, err := a.store.HasAnySpaceMembership(ctx, email)
	return err == nil && hasDelegation
}

func (a *API) authenticateRequest(r *http.Request) (*models.User, error) {
	ctx := r.Context()
	now := a.nowFn()

	// 1. Dev/Homologation X-User-Id / X-User-Email header switch (when AUTH_ALLOW_HEADER_SWITCH=true and AUTH_MODE != production)
	if a.allowHeaderSwitch && a.authMode != "production" {
		hdrUID := strings.TrimSpace(r.Header.Get("X-User-Id"))
		if hdrUID == "" {
			hdrUID = strings.TrimSpace(r.Header.Get("X-User-Email"))
		}
		if hdrUID == "" && r.URL.Path == "/api/events" {
			hdrUID = strings.TrimSpace(r.URL.Query().Get("user_id"))
		}
		if hdrUID != "" {
			var u *models.User
			var err error
			if strings.Contains(hdrUID, "@") {
				u, err = a.store.GetUserByEmail(ctx, hdrUID)
			} else {
				u, err = a.store.GetUserByID(ctx, hdrUID)
			}
			if err != nil || !u.Active {
				return nil, errors.New("usuário X-User-Id inválido ou inativo")
			}
			return u, nil
		}
	}

	// 2. Bearer token in Authorization header or ?token= on SSE
	authHeader := strings.TrimSpace(r.Header.Get("Authorization"))
	if authHeader != "" {
		if !strings.HasPrefix(strings.ToLower(authHeader), "bearer ") {
			return nil, errors.New("formato Authorization inválido")
		}
		tok := strings.TrimSpace(authHeader[7:])
		if tok == "" {
			return nil, errors.New("token vazio")
		}
		u, err := a.store.GetUserBySession(ctx, tok, now)
		if err != nil || !u.Active {
			return nil, errors.New("sessão inválida ou expirada")
		}
		return u, nil
	}

	if qTok := strings.TrimSpace(r.URL.Query().Get("token")); qTok != "" && r.URL.Path == "/api/events" && a.authMode != "production" {
		u, err := a.store.GetUserBySession(ctx, qTok, now)
		if err != nil || !u.Active {
			return nil, errors.New("token SSE inválido")
		}
		return u, nil
	}

	// 3. HttpOnly Cookie permaplan_session
	if ck, err := r.Cookie(sessionCookieName); err == nil && strings.TrimSpace(ck.Value) != "" {
		u, uErr := a.store.GetUserBySession(ctx, strings.TrimSpace(ck.Value), now)
		if uErr == nil && u.Active {
			return u, nil
		}
		if a.authMode == "production" {
			return nil, errors.New("cookie de sessão inválido ou expirado")
		}
	}

	// 4. Production strictly requires authenticated session
	if a.authMode == "production" || !a.allowHeaderSwitch {
		return nil, errors.New("autenticação obrigatória")
	}

	// 5. Zero-Setup Dev fallback (initial SPA boot before selecting persona)
	u, err := a.store.GetUserByID(ctx, a.defaultDevUserID)
	if err != nil || !u.Active {
		users, lErr := a.store.ListUsers(ctx, true)
		if lErr != nil || len(users) == 0 {
			return nil, errors.New("nenhum usuário ativo disponível")
		}
		return &users[0], nil
	}
	return u, nil
}

func (a *API) effectiveSpaceRole(ctx context.Context, u *models.User, spaceKey string) (string, int, error) {
	role, err := a.store.GetEffectiveSpaceRole(ctx, u, spaceKey)
	if err != nil {
		return "", 0, err
	}
	return role, spaceRoleRank(role), nil
}

func (a *API) requireSignedIn(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		u, err := a.authenticateRequest(r)
		if err != nil || u == nil {
			writeJSON(w, http.StatusUnauthorized, map[string]any{
				"ok":    false,
				"error": "Não autenticado: " + err.Error(),
			})
			return
		}
		ctx := context.WithValue(r.Context(), userCtxKey, u)
		next(w, r.WithContext(ctx))
	}
}

func (a *API) requireMainAdmin(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		u, err := a.authenticateRequest(r)
		if err != nil || u == nil {
			writeJSON(w, http.StatusUnauthorized, map[string]any{
				"ok":    false,
				"error": "Não autenticado: " + err.Error(),
			})
			return
		}
		if !models.IsMainAdminEmail(u.Email) {
			writeJSON(w, http.StatusForbidden, map[string]any{
				"ok":            false,
				"error":         "Acesso negado (403): operação exclusiva dos Main Admins globais (Vinicius Pinheiro e Guilherme Pandur)",
				"required_role": "main_admin",
				"current_email": u.Email,
			})
			return
		}
		ctx := context.WithValue(r.Context(), userCtxKey, u)
		next(w, r.WithContext(ctx))
	}
}

func (a *API) requireSpaceRole(minSpaceRole string, next http.HandlerFunc) http.HandlerFunc {
	minRank := spaceRoleRank(minSpaceRole)
	return func(w http.ResponseWriter, r *http.Request) {
		u, err := a.authenticateRequest(r)
		if err != nil || u == nil {
			writeJSON(w, http.StatusUnauthorized, map[string]any{
				"ok":    false,
				"error": "Não autenticado: " + err.Error(),
			})
			return
		}
		spaceKey := r.PathValue("spaceKey")
		myRole, rank, roleErr := a.effectiveSpaceRole(r.Context(), u, spaceKey)
		if roleErr != nil {
			mapStoreError(w, roleErr)
			return
		}
		if rank < minRank {
			curLabel := myRole
			if curLabel == "" {
				curLabel = "none"
			}
			writeJSON(w, http.StatusForbidden, map[string]any{
				"ok":                  false,
				"error":               fmt.Sprintf("Acesso negado ao espaço '%s' (403): requer permissão '%s' (atual: '%s')", strings.ToUpper(spaceKey), minSpaceRole, curLabel),
				"required_space_role": minSpaceRole,
				"current_space_role":  myRole,
			})
			return
		}
		ctx := context.WithValue(r.Context(), userCtxKey, u)
		ctx = context.WithValue(ctx, spaceRoleCtxKey, myRole)
		next(w, r.WithContext(ctx))
	}
}

func (a *API) issueSessionResponse(w http.ResponseWriter, r *http.Request, u *models.User) {
	_, _ = a.store.DeleteExpiredSessions(r.Context(), a.nowFn())
	token := generateSessionToken()
	expires := a.nowFn().Add(24 * time.Hour)
	if err := a.store.CreateSession(r.Context(), token, u.ID, expires); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Falha ao criar sessão"})
		return
	}

	http.SetCookie(w, &http.Cookie{
		Name:     sessionCookieName,
		Value:    token,
		Path:     "/",
		HttpOnly: true,
		Secure:   a.authMode == "production",
		SameSite: http.SameSiteLaxMode,
		MaxAge:   86400,
	})

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":    true,
		"token": token,
		"user":  u,
	})
}

func (a *API) verifyGoogleIDToken(ctx context.Context, credential string) (email string, name string, picture string, status int, err error) {
	expectedClientID := a.getGoogleClientID()
	if a.authMode == "production" && expectedClientID == "" {
		return "", "", "", http.StatusServiceUnavailable, errors.New("GOOGLE_CLIENT_ID não configurado em produção")
	}

	trimmedCred := strings.TrimSpace(credential)
	// F6 Hardening: Verify RS256 Google ID Token locally via cached JWKS first (< 1ms)
	if a.jwks != nil && strings.Count(trimmedCred, ".") == 2 {
		jEmail, jName, jErr := a.jwks.VerifyIDToken(ctx, trimmedCred, expectedClientID, a.nowFn())
		if jErr == nil {
			return jEmail, jName, "", http.StatusOK, nil
		}
		// Reject immediately on explicit cryptographic/claim validation errors;
		// only fall back to Google tokeninfo if JWKS fetch/key lookup failed.
		if errors.Is(jErr, errJWTInvalidToken) {
			return "", "", "", http.StatusUnauthorized, jErr
		}
	}

	reqCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()

	endpoint := strings.TrimRight(a.googleTokenInfoURL, "/")
	if endpoint == "" {
		endpoint = "https://oauth2.googleapis.com/tokeninfo"
	}
	u := endpoint + "?id_token=" + url.QueryEscape(trimmedCred)

	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, u, nil)
	if err != nil {
		return "", "", "", http.StatusUnauthorized, errors.New("falha ao montar validação OIDC Google")
	}
	httpClient := &http.Client{Timeout: 5 * time.Second}
	resp, err := httpClient.Do(req)
	if err != nil {
		return "", "", "", http.StatusUnauthorized, errors.New("falha de rede ao validar ID Token Google")
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return "", "", "", http.StatusUnauthorized, errors.New("ID Token Google inválido ou expirado")
	}

	var payload map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		return "", "", "", http.StatusUnauthorized, errors.New("resposta OIDC Google inválida")
	}

	rawEmail, _ := payload["email"].(string)
	email = models.NormalizeEmail(rawEmail)
	if email == "" || !strings.Contains(email, "@") {
		return "", "", "", http.StatusUnauthorized, errors.New("token Google sem e-mail válido")
	}

	verified := false
	switch v := payload["email_verified"].(type) {
	case bool:
		verified = v
	case string:
		verified = strings.EqualFold(strings.TrimSpace(v), "true")
	}
	if !verified {
		return "", "", "", http.StatusUnauthorized, errors.New("e-mail Google não verificado")
	}

	if expectedClientID != "" || a.authMode == "production" {
		aud, _ := payload["aud"].(string)
		if strings.TrimSpace(aud) != expectedClientID {
			return "", "", "", http.StatusUnauthorized, errors.New("Client ID (aud) do token Google não corresponde a esta aplicação")
		}
	}

	rawName, _ := payload["name"].(string)
	rawPicture, _ := payload["picture"].(string)
	return email, strings.TrimSpace(rawName), strings.TrimSpace(rawPicture), http.StatusOK, nil
}

func (a *API) handleGoogleAuth(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, 2<<20)
	var req struct {
		Credential string `json:"credential"`
		Email      string `json:"email"`
		Name       string `json:"name"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "JSON inválido"})
		return
	}

	cred := strings.TrimSpace(req.Credential)
	rawEmail := models.NormalizeEmail(req.Email)
	displayName := strings.TrimSpace(req.Name)

	var verifiedEmail string
	var verifiedPicture string
	if cred != "" {
		tokEmail, tokName, tokPicture, status, err := a.verifyGoogleIDToken(r.Context(), cred)
		if err != nil {
			writeJSON(w, status, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		verifiedEmail = tokEmail
		verifiedPicture = tokPicture
		if tokName != "" {
			displayName = tokName
		}
	} else if rawEmail != "" {
		if a.authMode == "production" {
			writeJSON(w, http.StatusUnauthorized, map[string]any{
				"ok":    false,
				"error": "Em modo produção o ID Token Google (credential) é obrigatório",
			})
			return
		}
		if !strings.Contains(rawEmail, "@") {
			writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Formato de e-mail inválido"})
			return
		}
		verifiedEmail = rawEmail
	} else {
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": "Informe 'credential' (Google ID Token) ou 'email' corporativo",
		})
		return
	}

	if !a.isAllowedGoogleEmail(r.Context(), verifiedEmail) {
		writeJSON(w, http.StatusForbidden, map[string]any{
			"ok":    false,
			"error": "Acesso restrito a contas corporativas @grupopermaneo.com.br ou e-mails previamente convidados em um Espaço",
		})
		return
	}

	u, err := a.store.UpsertCorporateUser(r.Context(), verifiedEmail, displayName, "")
	if err != nil {
		mapStoreError(w, err)
		return
	}
	if verifiedPicture != "" {
		_ = a.store.UpdateUserAvatar(r.Context(), u.ID, verifiedPicture)
		u.AvatarURL = verifiedPicture
	}

	a.issueSessionResponse(w, r, u)
}

func (a *API) handleLogin(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, 2<<20)
	var req struct {
		Email    string `json:"email"`
		Password string `json:"password"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "JSON inválido"})
		return
	}
	email := models.NormalizeEmail(req.Email)
	if email == "" || req.Password == "" {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "E-mail e senha são obrigatórios"})
		return
	}

	u, err := a.store.GetUserByEmail(r.Context(), email)
	if err != nil || !u.Active {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "Credenciais inválidas ou colaborador inativo"})
		return
	}

	if u.PasswordHash != "" {
		if !db.VerifyPassword(req.Password, u.PasswordHash) {
			writeJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "Credenciais inválidas"})
			return
		}
	} else if a.authMode == "production" {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "Senha não provisionada em produção; utilize Google SSO"})
		return
	}

	a.issueSessionResponse(w, r, u)
}

func (a *API) handleLogout(w http.ResponseWriter, r *http.Request) {
	if authHeader := strings.TrimSpace(r.Header.Get("Authorization")); strings.HasPrefix(strings.ToLower(authHeader), "bearer ") {
		_ = a.store.DeleteSession(r.Context(), strings.TrimSpace(authHeader[7:]))
	}
	if ck, err := r.Cookie(sessionCookieName); err == nil && strings.TrimSpace(ck.Value) != "" {
		_ = a.store.DeleteSession(r.Context(), strings.TrimSpace(ck.Value))
	}
	http.SetCookie(w, &http.Cookie{
		Name:     sessionCookieName,
		Value:    "",
		Path:     "/",
		HttpOnly: true,
		MaxAge:   -1,
	})
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}
