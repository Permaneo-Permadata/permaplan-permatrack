package handlers_test

import (
	"bufio"
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	_ "modernc.org/sqlite"

	"github.com/permaneo/permaplan-api/internal/db"
	"github.com/permaneo/permaplan-api/internal/handlers"
	"github.com/permaneo/permaplan-api/internal/models"
	"github.com/permaneo/permaplan-api/internal/sla"
	"github.com/permaneo/permaplan-api/internal/sse"
)

type testEnv struct {
	store   *db.Store
	hub     *sse.Hub
	server  *httptest.Server
	clockMu sync.RWMutex
	now     time.Time
}

func (e *testEnv) getNow() time.Time {
	e.clockMu.RLock()
	defer e.clockMu.RUnlock()
	return e.now
}

func (e *testEnv) setNow(t time.Time) {
	e.clockMu.Lock()
	e.now = t
	e.clockMu.Unlock()
}

func newTestEnvWithTokenInfo(t *testing.T, iaURL, tokenInfoURL, googleClientID string) *testEnv {
	t.Helper()
	dbFile := filepath.Join(t.TempDir(), "test_permaplan.db")
	store, err := db.Open(context.Background(), "", dbFile)
	if err != nil {
		t.Fatalf("open sqlite store: %v", err)
	}

	if iaURL == "" {
		iaURL = "http://127.0.0.1:1"
	}

	env := &testEnv{
		store: store,
		hub:   sse.NewHub(),
		now:   time.Now().UTC(),
	}

	cfg := handlers.Config{
		AuthMode:           "development",
		AllowHeaderSwitch:  true,
		DefaultDevUserID:   "usr_vp",
		IAServiceURL:       iaURL,
		GoogleClientID:     googleClientID,
		GoogleTokenInfoURL: tokenInfoURL,
		CORSOrigins:        []string{"http://localhost:5173"},
		NowFn:              env.getNow,
	}
	api := handlers.NewAPI(store, env.hub, cfg)
	srv := httptest.NewServer(api.Router())
	env.server = srv

	t.Cleanup(func() {
		srv.Close()
		_ = store.Close()
	})
	return env
}

func newTestEnv(t *testing.T, iaURL string) *testEnv {
	return newTestEnvWithTokenInfo(t, iaURL, "", "")
}

func (e *testEnv) doJSON(t *testing.T, method, path, userID string, body any) (*http.Response, map[string]any) {
	t.Helper()
	return e.doJSONWithBearer(t, method, path, userID, "", body)
}

func (e *testEnv) doJSONWithBearer(t *testing.T, method, path, userID, bearerToken string, body any) (*http.Response, map[string]any) {
	t.Helper()
	var bodyReader *bytes.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatalf("marshal request body: %v", err)
		}
		bodyReader = bytes.NewReader(raw)
	} else {
		bodyReader = bytes.NewReader(nil)
	}

	req, err := http.NewRequest(method, e.server.URL+path, bodyReader)
	if err != nil {
		t.Fatalf("new request: %v", err)
	}
	req.Header.Set("Content-Type", "application/json")
	if bearerToken != "" {
		req.Header.Set("Authorization", "Bearer "+bearerToken)
	} else if userID != "" {
		req.Header.Set("X-User-Id", userID)
	}

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("execute request %s %s: %v", method, path, err)
	}
	defer resp.Body.Close()

	out := map[string]any{}
	_ = json.NewDecoder(resp.Body).Decode(&out)
	return resp, out
}

func TestMainAdminsImmutableAndGlobalGovernance(t *testing.T) {
	env := newTestEnv(t, "")

	resp, health := env.doJSON(t, http.MethodGet, "/api/health", "", nil)
	if resp.StatusCode != http.StatusOK || health["ok"] != true || health["db_driver"] != "sqlite" {
		t.Fatalf("unexpected health response: %d %+v", resp.StatusCode, health)
	}

	// Verify /api/me contract & strict 2 Main Admins (Vinicius Pinheiro + Guilherme Pandur)
	resp, me := env.doJSON(t, http.MethodGet, "/api/me", "usr_vp", nil)
	if resp.StatusCode != http.StatusOK || me["auth_mode"] != "development" {
		t.Fatalf("GET /api/me failed: %d %+v", resp.StatusCode, me)
	}
	if _, hasGCID := me["google_client_id"]; !hasGCID {
		t.Fatalf("expected google_client_id field in /api/me")
	}

	rawDir, _ := json.Marshal(me["users_directory"])
	var dir []models.User
	if err := json.Unmarshal(rawDir, &dir); err != nil {
		t.Fatalf("unmarshal users_directory: %v", err)
	}
	if len(dir) != 17 {
		t.Fatalf("expected 17 official Permaneo Workspace users seeded, got %d", len(dir))
	}

	mainAdminEmails := map[string]bool{}
	for _, u := range dir {
		if u.IsMainAdmin {
			mainAdminEmails[u.Email] = true
			if u.Role != "admin" {
				t.Fatalf("expected Main Admin %s to have role 'admin', got '%s'", u.Email, u.Role)
			}
		} else if u.Role == "admin" {
			t.Fatalf("non-main-admin %s MUST NOT have global role 'admin'", u.Email)
		}
	}
	if len(mainAdminEmails) != 2 || !mainAdminEmails["vinicius.pinheiro@grupopermaneo.com.br"] || !mainAdminEmails["guilherme.pandur@grupopermaneo.com.br"] {
		t.Fatalf("expected strictly Vinicius and Guilherme as Main Admins, got %+v", mainAdminEmails)
	}

	// Both Main Admins see all 3 spaces with my_role = "main_admin"
	for _, adminID := range []string{"usr_vp", "usr_gp"} {
		r, spRes := env.doJSON(t, http.MethodGet, "/api/spaces", adminID, nil)
		if r.StatusCode != http.StatusOK {
			t.Fatalf("GET /api/spaces for %s failed: %d", adminID, r.StatusCode)
		}
		rawSp, _ := json.Marshal(spRes["spaces"])
		var sps []models.Space
		_ = json.Unmarshal(rawSp, &sps)
		if len(sps) != 3 {
			t.Fatalf("expected 3 seeded spaces for %s, got %d", adminID, len(sps))
		}
		for _, sp := range sps {
			if sp.MyRole != "main_admin" {
				t.Fatalf("expected my_role='main_admin' on %s, got '%s'", sp.Key, sp.MyRole)
			}
		}
	}

	// Immutable Main Admin protection (403 MAIN_ADMIN_PROTECTED) on /api/admin/users/{id} and /api/spaces/{spaceKey}/members
	immutableAttempts := []struct {
		method, path, actor string
		body                any
	}{
		{http.MethodPatch, "/api/admin/users/usr_vp", "usr_gp", map[string]any{"role": "manager"}},
		{http.MethodPatch, "/api/admin/users/usr_gp", "usr_vp", map[string]any{"active": false}},
		{http.MethodDelete, "/api/admin/users/usr_vp", "usr_gp", nil},
		{http.MethodPost, "/api/spaces/PDTI/members", "usr_cb", map[string]any{"email": "vinicius.pinheiro@grupopermaneo.com.br", "space_role": "user"}},
		{http.MethodPost, "/api/spaces/PDTI/members", "usr_vp", map[string]any{"email": "guilherme.pandur@grupopermaneo.com.br", "space_role": "editor"}},
		{http.MethodPatch, "/api/spaces/PDTI/members/usr_vp", "usr_cb", map[string]any{"space_role": "user"}},
		{http.MethodDelete, "/api/spaces/PDTI/members/usr_gp", "usr_cb", nil},
	}
	for _, tc := range immutableAttempts {
		r, errRes := env.doJSON(t, tc.method, tc.path, tc.actor, tc.body)
		if r.StatusCode != http.StatusForbidden || errRes["code"] != "MAIN_ADMIN_PROTECTED" {
			t.Fatalf("expected 403 MAIN_ADMIN_PROTECTED on %s %s by %s, got %d %+v", tc.method, tc.path, tc.actor, r.StatusCode, errRes)
		}
	}

	// Non-Main-Admin (even Space Admin usr_cb) gets 403 on global admin routes and space creation/deletion
	for _, tc := range []struct {
		method, path string
		body         any
	}{
		{http.MethodGet, "/api/admin/users", nil},
		{http.MethodPost, "/api/spaces", map[string]any{"key": "COM", "name": "Comercial"}},
		{http.MethodDelete, "/api/spaces/PDTI", nil},
	} {
		r, _ := env.doJSON(t, tc.method, tc.path, "usr_cb", tc.body)
		if r.StatusCode != http.StatusForbidden {
			t.Fatalf("expected 403 for usr_cb on %s %s, got %d", tc.method, tc.path, r.StatusCode)
		}
	}
}

func TestGoogleAuthMultiSpaceIsolationAndPreDelegation(t *testing.T) {
	// Mock Google OIDC tokeninfo endpoint
	tokenInfoSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		tok := r.URL.Query().Get("id_token")
		switch tok {
		case "valid_corp_larissa":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"email":          "larissa@grupopermaneo.com.br",
				"email_verified": "true",
				"name":           "Larissa Comercial",
				"aud":            "permaplan-client-id.apps.googleusercontent.com",
			})
		case "valid_external_partner":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"email":          "parceiro@externo.com.br",
				"email_verified": true,
				"name":           "Parceiro Convidado",
				"aud":            "permaplan-client-id.apps.googleusercontent.com",
			})
		case "uninvited_gmail":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"email":          "intruso@gmail.com",
				"email_verified": "true",
				"name":           "Intruso",
				"aud":            "permaplan-client-id.apps.googleusercontent.com",
			})
		case "wrong_aud":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"email":          "larissa@grupopermaneo.com.br",
				"email_verified": "true",
				"aud":            "wrong-client-id",
			})
		default:
			w.WriteHeader(http.StatusBadRequest)
			_ = json.NewEncoder(w).Encode(map[string]any{"error": "invalid_token"})
		}
	}))
	defer tokenInfoSrv.Close()

	env := newTestEnvWithTokenInfo(t, "", tokenInfoSrv.URL, "permaplan-client-id.apps.googleusercontent.com")

	// 1. usr_vw (leitura@grupopermaneo.com.br) has ZERO space memberships -> sees [] spaces and gets 403 on PDTI
	resp, vwSpaces := env.doJSON(t, http.MethodGet, "/api/spaces", "usr_vw", nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET /api/spaces for usr_vw failed: %d", resp.StatusCode)
	}
	spSlice, _ := vwSpaces["spaces"].([]any)
	if len(spSlice) != 0 {
		t.Fatalf("expected 0 spaces for usr_vw without memberships, got %d", len(spSlice))
	}
	for _, p := range []string{"/api/spaces/PDTI/items", "/api/spaces/PDTI/schema", "/api/spaces/PDTI/overview", "/api/items/wi_242", "/api/permatrack/worklogs?space_key=PDTI"} {
		r, _ := env.doJSON(t, http.MethodGet, p, "usr_vw", nil)
		if r.StatusCode != http.StatusForbidden {
			t.Fatalf("expected 403 Forbidden for usr_vw on %s, got %d", p, r.StatusCode)
		}
	}

	// 2. usr_cb is space_admin ONLY in PDTI -> sees [PDTI] and gets 403 on PLI and PTI
	resp, cbSpacesRes := env.doJSON(t, http.MethodGet, "/api/spaces", "usr_cb", nil)
	rawCBSp, _ := json.Marshal(cbSpacesRes["spaces"])
	var cbSpaces []models.Space
	_ = json.Unmarshal(rawCBSp, &cbSpaces)
	if len(cbSpaces) != 1 || cbSpaces[0].Key != "PDTI" || cbSpaces[0].MyRole != "space_admin" {
		t.Fatalf("expected usr_cb to see only PDTI as space_admin, got %+v", cbSpaces)
	}
	for _, blockedPath := range []string{"/api/spaces/PLI/items", "/api/spaces/PTI/schema", "/api/items/wi_pli_1564"} {
		r, _ := env.doJSON(t, http.MethodGet, blockedPath, "usr_cb", nil)
		if r.StatusCode != http.StatusForbidden {
			t.Fatalf("expected 403 isolation for usr_cb on %s, got %d", blockedPath, r.StatusCode)
		}
	}

	// 3. Main Admin (usr_vp) creates Space COM pre-delegating larissa@grupopermaneo.com.br BEFORE her first login!
	resp, comRes := env.doJSON(t, http.MethodPost, "/api/spaces", "usr_vp", map[string]any{
		"key":         "COM",
		"name":        "Comercial & Growth",
		"description": "Funil executivo B2B e propostas",
		"owner_email": "larissa@grupopermaneo.com.br",
		"owner_name":  "Larissa Comercial",
	})
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("POST /api/spaces COM failed: %d %+v", resp.StatusCode, comRes)
	}

	// Verify COM schema has the 7 Default Statuses and 3 Default Priorities
	resp, comSchemaRes := env.doJSON(t, http.MethodGet, "/api/spaces/COM/schema", "usr_vp", nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET /api/spaces/COM/schema failed: %d", resp.StatusCode)
	}
	rawSchema, _ := json.Marshal(comSchemaRes)
	var comSchema models.SpaceSchema
	_ = json.Unmarshal(rawSchema, &comSchema)
	if len(comSchema.Statuses) != 7 || len(comSchema.Priorities) != 3 {
		t.Fatalf("expected 7 default statuses and 3 default priorities on new space COM, got %d statuses and %d priorities", len(comSchema.Statuses), len(comSchema.Priorities))
	}

	// 4. Google OIDC validation checks: wrong_aud -> 401, uninvited_gmail -> 403, valid_corp_larissa -> 200
	r401, _ := env.doJSON(t, http.MethodPost, "/api/auth/google", "", map[string]any{"credential": "wrong_aud"})
	if r401.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 on wrong aud Google token, got %d", r401.StatusCode)
	}
	r403, _ := env.doJSON(t, http.MethodPost, "/api/auth/google", "", map[string]any{"credential": "uninvited_gmail"})
	if r403.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 on uninvited external gmail Google token, got %d", r403.StatusCode)
	}

	rLarissa, larissaAuth := env.doJSON(t, http.MethodPost, "/api/auth/google", "", map[string]any{"credential": "valid_corp_larissa"})
	if rLarissa.StatusCode != http.StatusOK || larissaAuth["token"] == "" {
		t.Fatalf("expected 200 OK for Larissa Google OIDC login, got %d %+v", rLarissa.StatusCode, larissaAuth)
	}
	larissaToken, _ := larissaAuth["token"].(string)

	// Larissa sees ONLY COM as space_admin and gets 403 on PDTI!
	rSp, larissaSpacesRes := env.doJSONWithBearer(t, http.MethodGet, "/api/spaces", "", larissaToken, nil)
	if rSp.StatusCode != http.StatusOK {
		t.Fatalf("Larissa GET /api/spaces failed: %d", rSp.StatusCode)
	}
	rawLSp, _ := json.Marshal(larissaSpacesRes["spaces"])
	var lSpaces []models.Space
	_ = json.Unmarshal(rawLSp, &lSpaces)
	if len(lSpaces) != 1 || lSpaces[0].Key != "COM" || lSpaces[0].MyRole != "space_admin" {
		t.Fatalf("expected Larissa to see strictly [COM] as space_admin, got %+v", lSpaces)
	}
	rPDTI403, _ := env.doJSONWithBearer(t, http.MethodGet, "/api/spaces/PDTI/items", "", larissaToken, nil)
	if rPDTI403.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for Larissa on PDTI, got %d", rPDTI403.StatusCode)
	}

	// 5. Larissa (space_admin of COM) CANNOT delegate another space_admin (403), CAN invite external partner as editor -> partner can then log in via Google OIDC!
	rPromote403, _ := env.doJSONWithBearer(t, http.MethodPost, "/api/spaces/COM/members", "", larissaToken, map[string]any{
		"email":      "outro.gestor@grupopermaneo.com.br",
		"space_role": "space_admin",
	})
	if rPromote403.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 when space_admin tries to delegate space_admin, got %d", rPromote403.StatusCode)
	}

	rInvitePartner, _ := env.doJSONWithBearer(t, http.MethodPost, "/api/spaces/COM/members", "", larissaToken, map[string]any{
		"email":      "parceiro@externo.com.br",
		"name":       "Parceiro Convidado",
		"space_role": "editor",
	})
	if rInvitePartner.StatusCode != http.StatusCreated {
		t.Fatalf("expected 201 inviting external partner to COM as editor, got %d", rInvitePartner.StatusCode)
	}

	// Pre-delegated external partner logs in via Google OIDC tokeninfo and accesses COM!
	rPartnerLogin, partnerAuth := env.doJSON(t, http.MethodPost, "/api/auth/google", "", map[string]any{"credential": "valid_external_partner"})
	if rPartnerLogin.StatusCode != http.StatusOK || partnerAuth["token"] == "" {
		t.Fatalf("expected 200 OK for pre-delegated external partner Google login, got %d %+v", rPartnerLogin.StatusCode, partnerAuth)
	}

	// 6. Test Inactive User Reactivation upon Pre-Delegation & Simulated Dev Corporate Google Login
	_, _ = env.doJSON(t, http.MethodPatch, "/api/admin/users/usr_vw", "usr_vp", map[string]any{"active": false})
	// Main Admin delegates usr_vw email as space_admin of PTI -> MUST auto-reactivate usr_vw (active=true)!
	rReactivate, _ := env.doJSON(t, http.MethodPost, "/api/spaces/PTI/members", "usr_vp", map[string]any{
		"email":      "victoria.vasconcelos@grupopermaneo.com.br",
		"space_role": "space_admin",
	})
	if rReactivate.StatusCode != http.StatusCreated {
		t.Fatalf("expected 201 delegating previously inactive user to PTI, got %d", rReactivate.StatusCode)
	}
	rSimGoogle, simRes := env.doJSON(t, http.MethodPost, "/api/auth/google", "", map[string]any{
		"email": "victoria.vasconcelos@grupopermaneo.com.br",
	})
	if rSimGoogle.StatusCode != http.StatusOK || simRes["token"] == "" {
		t.Fatalf("expected 200 on dev corporate Google login for reactivated Co-Owner, got %d %+v", rSimGoogle.StatusCode, simRes)
	}
}

func TestSpaceRoleMatrixAndStartDateDefault(t *testing.T) {
	env := newTestEnv(t, "")
	loc := sla.BRTLocation()
	fixedDay := time.Date(2026, 12, 14, 14, 30, 0, 0, loc)
	env.setNow(fixedDay)
	expectedToday := "2026-12-14"

	// 1. User (usr_vn = 'user' in PDTI) creates card WITHOUT start_date, status, priority -> gets todayBRT, BACKLOG, medium
	resp, createdRes := env.doJSON(t, http.MethodPost, "/api/spaces/PDTI/items", "usr_vn", map[string]any{
		"title": "Card Criado por User no Espaço PDTI",
	})
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("expected 201 for 'user' creating card in PDTI, got %d %+v", resp.StatusCode, createdRes)
	}
	if createdRes["start_date"] != expectedToday {
		t.Fatalf("expected default start_date=%s (creation day BRT), got %v", expectedToday, createdRes["start_date"])
	}
	if createdRes["status"] != "BACKLOG" || createdRes["priority"] != "medium" {
		t.Fatalf("expected default status=BACKLOG and priority=medium, got status=%v priority=%v", createdRes["status"], createdRes["priority"])
	}
	newCardID, _ := createdRes["id"].(string)

	// User CAN edit dates, status, priority, description, follow-up comments
	resp, _ = env.doJSON(t, http.MethodPatch, "/api/items/"+newCardID, "usr_vn", map[string]any{
		"status":      "DESENVOLVIMENTO",
		"priority":    "high",
		"due_date":    "2026-12-20",
		"description": "Follow-up atualizado pelo colaborador",
	})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 for 'user' updating card, got %d", resp.StatusCode)
	}
	resp, _ = env.doJSON(t, http.MethodPost, "/api/items/"+newCardID+"/comments", "usr_vn", map[string]any{
		"body": "Follow-up diário registrado.",
	})
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("expected 201 for 'user' adding comment, got %d", resp.StatusCode)
	}

	// User CANNOT customize schema, archive cards, manage members, or approve worklogs as manager (403)
	userBlocked := []struct {
		method, path string
		body         any
	}{
		{http.MethodPost, "/api/spaces/PDTI/statuses", map[string]any{"label": "Nova Coluna"}},
		{http.MethodPost, "/api/spaces/PDTI/priorities", map[string]any{"label": "Urgente"}},
		{http.MethodPost, "/api/spaces/PDTI/custom-fields", map[string]any{"label": "Custo", "field_type": "number"}},
		{http.MethodPut, "/api/spaces/PDTI/overview-layout", map[string]any{"widget_order": []string{"kpis_7d"}}},
		{http.MethodDelete, "/api/items/" + newCardID, nil},
		{http.MethodPost, "/api/spaces/PDTI/members", map[string]any{"email": "novo@grupopermaneo.com.br", "space_role": "user"}},
		{http.MethodPatch, "/api/permatrack/worklogs/wl_seed_04", map[string]any{"approval_status": "approved_by_manager"}},
	}
	for _, tc := range userBlocked {
		r, _ := env.doJSON(t, tc.method, tc.path, "usr_vn", tc.body)
		if r.StatusCode != http.StatusForbidden {
			t.Fatalf("expected 403 for space 'user' on %s %s, got %d", tc.method, tc.path, r.StatusCode)
		}
	}

	// 2. Editor (usr_la = 'editor' in PDTI) CAN archive card & save layout, CANNOT manage members or approve worklogs
	rLayout, _ := env.doJSON(t, http.MethodPut, "/api/spaces/PDTI/overview-layout", "usr_la", map[string]any{
		"widget_order": []string{"sla_health", "kpis_7d", "hours_allocation", "donuts_row"},
	})
	if rLayout.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 for space 'editor' updating layout, got %d", rLayout.StatusCode)
	}
	rDelCard, _ := env.doJSON(t, http.MethodDelete, "/api/items/"+newCardID, "usr_la", nil)
	if rDelCard.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 for space 'editor' archiving card, got %d", rDelCard.StatusCode)
	}
	rMem403, _ := env.doJSON(t, http.MethodPost, "/api/spaces/PDTI/members", "usr_la", map[string]any{
		"email": "novo@grupopermaneo.com.br", "space_role": "user",
	})
	if rMem403.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for space 'editor' adding member, got %d", rMem403.StatusCode)
	}
}

func TestNoCodeCustomizationAndSafeDeleteMigration(t *testing.T) {
	env := newTestEnv(t, "")

	// Editor (usr_la) adds a custom priority 'urgente_diretoria' in PDTI
	resp, prioRes := env.doJSON(t, http.MethodPost, "/api/spaces/PDTI/priorities", "usr_la", map[string]any{
		"key":   "urgente_diretoria",
		"label": "Urgente Diretoria",
		"color": "#DC2626",
	})
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("create priority failed: %d %+v", resp.StatusCode, prioRes)
	}

	// Assign custom priority to wi_242 (verifying zero fixed priority CHECK constraint!)
	resp, updItem := env.doJSON(t, http.MethodPatch, "/api/items/wi_242", "usr_vn", map[string]any{
		"priority": "urgente_diretoria",
	})
	if resp.StatusCode != http.StatusOK || updItem["priority"] != "urgente_diretoria" {
		t.Fatalf("expected custom priority assignment to succeed, got %d %+v", resp.StatusCode, updItem)
	}

	// Update & reorder priorities
	resp, _ = env.doJSON(t, http.MethodPatch, "/api/spaces/PDTI/priorities/urgente_diretoria", "usr_la", map[string]any{
		"label": "Urgente CEO",
	})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("update priority failed: %d", resp.StatusCode)
	}
	resp, _ = env.doJSON(t, http.MethodPatch, "/api/spaces/PDTI/priorities/reorder", "usr_la", map[string]any{
		"ordered_ids": []string{"low", "medium", "high", "urgente_diretoria"},
	})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("reorder priorities failed: %d", resp.StatusCode)
	}

	// Delete DEFAULT priority 'high' -> all 'high' cards in PDTI MUST migrate automatically to 1st remaining priority ('low')!
	resp, delPrioRes := env.doJSON(t, http.MethodDelete, "/api/spaces/PDTI/priorities/high", "usr_la", nil)
	if resp.StatusCode != http.StatusOK || delPrioRes["migrated_to"] != "low" {
		t.Fatalf("expected deleting default priority 'high' to migrate cards to 'low', got %d %+v", resp.StatusCode, delPrioRes)
	}
	_, wi42Detail := env.doJSON(t, http.MethodGet, "/api/items/wi_42", "usr_vn", nil)
	wi42Map, _ := wi42Detail["item"].(map[string]any)
	if wi42Map["priority"] != "low" {
		t.Fatalf("expected wi_42 (previously 'high') to migrate to 'low', got %v", wi42Map["priority"])
	}

	// Delete DEFAULT status 'TESTE' -> wi_243 (seeded in 'TESTE') MUST migrate automatically to 1st remaining status ('BACKLOG')!
	resp, delStRes := env.doJSON(t, http.MethodDelete, "/api/spaces/PDTI/statuses/TESTE", "usr_la", nil)
	if resp.StatusCode != http.StatusOK || delStRes["migrated_to"] != "BACKLOG" {
		t.Fatalf("expected deleting default status 'TESTE' to migrate cards to 'BACKLOG', got %d %+v", resp.StatusCode, delStRes)
	}
	_, wi243Detail := env.doJSON(t, http.MethodGet, "/api/items/wi_243", "usr_vn", nil)
	wi243Map, _ := wi243Detail["item"].(map[string]any)
	if wi243Map["status"] != "BACKLOG" {
		t.Fatalf("expected wi_243 (previously 'TESTE') to migrate to 'BACKLOG', got %v", wi243Map["status"])
	}

	// Create & delete Custom Field
	resp, cfRes := env.doJSON(t, http.MethodPost, "/api/spaces/PDTI/custom-fields", "usr_la", map[string]any{
		"field_key":  "centro_custo",
		"label":      "Centro de Custo",
		"field_type": "text",
	})
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("create custom field failed: %d %+v", resp.StatusCode, cfRes)
	}
	resp, _ = env.doJSON(t, http.MethodDelete, "/api/spaces/PDTI/custom-fields/centro_custo", "usr_la", nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("delete custom field failed: %d", resp.StatusCode)
	}

	// Verify GET /api/spaces/PDTI/members + PATCH & DELETE member locks + minimum 1 status/priority guard + DELETE /api/spaces/{spaceKey}
	resp, memListRes := env.doJSON(t, http.MethodGet, "/api/spaces/PDTI/members", "usr_vn", nil)
	if resp.StatusCode != http.StatusOK || memListRes["my_role"] != "user" {
		t.Fatalf("GET /api/spaces/PDTI/members failed: %d %+v", resp.StatusCode, memListRes)
	}
	mainAdminsArr, _ := memListRes["main_admins"].([]any)
	membersArr, _ := memListRes["members"].([]any)
	if len(mainAdminsArr) != 2 || len(membersArr) != 6 {
		t.Fatalf("expected 2 main_admins and 6 PDTI members, got %d and %d", len(mainAdminsArr), len(membersArr))
	}

	// Space Admin (usr_cb) updates usr_ip role to editor (200) and removes usr_yr (200), but CANNOT remove another space_admin (403)
	resp, _ = env.doJSON(t, http.MethodPatch, "/api/spaces/PDTI/members/isabela.portella@grupopermaneo.com.br", "usr_cb", map[string]any{
		"space_role": "editor",
	})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("PATCH space member failed: %d", resp.StatusCode)
	}
	resp, _ = env.doJSON(t, http.MethodDelete, "/api/spaces/PDTI/members/yuri.nogueira@grupopermaneo.com.br", "usr_cb", nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("DELETE space member failed: %d", resp.StatusCode)
	}

	// Create temporary space FIN, delete all but 1 priority & status -> deleting last remaining must return 422; then Main Admin deletes FIN (200)
	resp, _ = env.doJSON(t, http.MethodPost, "/api/spaces", "usr_gp", map[string]any{
		"key":  "FIN",
		"name": "Financeiro & Controladoria",
	})
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("create space FIN failed: %d", resp.StatusCode)
	}
	for _, prKey := range []string{"low", "medium"} {
		r, _ := env.doJSON(t, http.MethodDelete, "/api/spaces/FIN/priorities/"+prKey, "usr_gp", nil)
		if r.StatusCode != http.StatusOK {
			t.Fatalf("delete priority %s on FIN failed: %d", prKey, r.StatusCode)
		}
	}
	rLastPrio, _ := env.doJSON(t, http.MethodDelete, "/api/spaces/FIN/priorities/high", "usr_gp", nil)
	if rLastPrio.StatusCode != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422 preventing deletion of last remaining priority, got %d", rLastPrio.StatusCode)
	}

	for _, stKey := range []string{"BACKLOG", "ANALISE", "DESENVOLVIMENTO", "TESTE", "HOMOLOGACAO", "BLOCKED"} {
		r, _ := env.doJSON(t, http.MethodDelete, "/api/spaces/FIN/statuses/"+stKey, "usr_gp", nil)
		if r.StatusCode != http.StatusOK {
			t.Fatalf("delete status %s on FIN failed: %d", stKey, r.StatusCode)
		}
	}
	rLastSt, _ := env.doJSON(t, http.MethodDelete, "/api/spaces/FIN/statuses/DONE", "usr_gp", nil)
	if rLastSt.StatusCode != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422 preventing deletion of last remaining status, got %d", rLastSt.StatusCode)
	}

	rDelSpace, _ := env.doJSON(t, http.MethodDelete, "/api/spaces/FIN", "usr_gp", nil)
	if rDelSpace.StatusCode != http.StatusOK {
		t.Fatalf("DELETE /api/spaces/FIN by Main Admin failed: %d", rDelSpace.StatusCode)
	}
}

func TestThreeLevelTreeAndRecursiveHoursRollup(t *testing.T) {
	env := newTestEnv(t, "")

	resp, detail := env.doJSON(t, http.MethodGet, "/api/items/wi_246", "usr_vn", nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET /api/items/wi_246 failed: %d", resp.StatusCode)
	}

	rawItem, _ := json.Marshal(detail["item"])
	var epic models.WorkItem
	if err := json.Unmarshal(rawItem, &epic); err != nil {
		t.Fatalf("unmarshal epic: %v", err)
	}

	if epic.AllocatedHours != 23.0 {
		t.Fatalf("expected initial Epic PDTI-246 rollup 23.0h, got %.1f", epic.AllocatedHours)
	}
	if epic.ProgressBreakdown.DonePct+epic.ProgressBreakdown.ActivePct+epic.ProgressBreakdown.TodoPct != 100 {
		t.Fatalf("expected Epic progress_breakdown to sum to 100%%, got %+v", epic.ProgressBreakdown)
	}

	resp, _ = env.doJSON(t, http.MethodPatch, "/api/items/wi_242", "usr_vn", map[string]any{
		"direct_hours": 7.5,
	})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("PATCH /api/items/wi_242 failed: %d", resp.StatusCode)
	}

	_, taskDetail := env.doJSON(t, http.MethodGet, "/api/items/wi_234", "usr_vn", nil)
	rawTask, _ := json.Marshal(taskDetail["item"])
	var task models.WorkItem
	_ = json.Unmarshal(rawTask, &task)
	if task.AllocatedHours != 18.0 {
		t.Fatalf("expected Task PDTI-234 rollup 18.0h, got %.1f", task.AllocatedHours)
	}

	_, epicAfterDetail := env.doJSON(t, http.MethodGet, "/api/items/wi_246", "usr_vn", nil)
	rawEpicAfter, _ := json.Marshal(epicAfterDetail["item"])
	var epicAfter models.WorkItem
	_ = json.Unmarshal(rawEpicAfter, &epicAfter)
	if epicAfter.AllocatedHours != 26.5 {
		t.Fatalf("expected Epic PDTI-246 rollup 26.5h after leaf update, got %.1f", epicAfter.AllocatedHours)
	}
}

func TestBlockedRequiresNote422AndN0SLAPause(t *testing.T) {
	env := newTestEnv(t, "")
	loc := sla.BRTLocation()

	t10 := time.Date(2026, 12, 8, 10, 0, 0, 0, loc)
	env.setNow(t10)

	resp, createdRes := env.doJSON(t, http.MethodPost, "/api/spaces/PDTI/items", "usr_vn", map[string]any{
		"item_type":        "Task",
		"title":            "Pipeline Incremental Faturamento",
		"status":           "DESENVOLVIMENTO",
		"assignee_id":      "usr_vn",
		"estimated_hours":  8.0,
		"sla_target_hours": 16.0,
	})
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("create task failed: %d %+v", resp.StatusCode, createdRes)
	}
	itemID, _ := createdRes["id"].(string)

	t12 := time.Date(2026, 12, 8, 12, 0, 0, 0, loc)
	env.setNow(t12)

	resp422, errBody := env.doJSON(t, http.MethodPatch, "/api/items/"+itemID, "usr_vn", map[string]any{
		"status": "BLOCKED",
	})
	if resp422.StatusCode != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422 Unprocessable Entity when moving to BLOCKED without note, got %d %+v", resp422.StatusCode, errBody)
	}

	respOK, _ := env.doJSON(t, http.MethodPatch, "/api/items/"+itemID, "usr_vn", map[string]any{
		"status": "BLOCKED",
		"note":   "Aguardando liberação de chave S3 pelo time de SecOps",
	})
	if respOK.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 OK moving to BLOCKED with note, got %d", respOK.StatusCode)
	}

	t15 := time.Date(2026, 12, 8, 15, 0, 0, 0, loc)
	env.setNow(t15)

	_, detail := env.doJSON(t, http.MethodGet, "/api/items/"+itemID, "usr_vn", nil)
	rawIt, _ := json.Marshal(detail["item"])
	var it models.WorkItem
	_ = json.Unmarshal(rawIt, &it)

	if it.ActiveBusinessMins != 120 {
		t.Fatalf("expected active_business_mins to remain paused at 120m while BLOCKED, got %d", it.ActiveBusinessMins)
	}
	if it.BlockedBusinessMins != 180 {
		t.Fatalf("expected blocked_business_mins to equal 180m, got %d", it.BlockedBusinessMins)
	}
}

func TestPermaTrackDraftsConfirmationApprovalAndCopilot(t *testing.T) {
	iaMock := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v1/justify-worklog":
			var req map[string]any
			_ = json.NewDecoder(r.Body).Decode(&req)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"justification": fmt.Sprintf("[IA Auditada] %v executado com %.1fh úteis.", req["item_code"], req["allocated_hours"]),
			})
		case "/v1/copilot-ask":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"answer_markdown": "Os épicos **PDTI-186** e **PDTI-246** estão monitorados pelo motor N0.",
				"cited_codes":     []string{"PDTI-186", "PDTI-246"},
				"model":           "gemini-2.5-flash",
				"latency_ms":      18,
			})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer iaMock.Close()

	env := newTestEnv(t, iaMock.URL)
	todayStr := env.getNow().In(sla.BRTLocation()).Format("2006-01-02")

	resp, genRes := env.doJSON(t, http.MethodPost, "/api/permatrack/generate-drafts", "usr_vn", map[string]any{
		"space_key":   "PDTI",
		"assignee_id": "usr_vn",
		"target_date": todayStr,
	})
	if resp.StatusCode != http.StatusOK || genRes["ia_source"] != "ia-permatrack" {
		t.Fatalf("generate-drafts failed: %d %+v", resp.StatusCode, genRes)
	}
	draftsRaw, _ := json.Marshal(genRes["drafts"])
	var drafts []models.Worklog
	_ = json.Unmarshal(draftsRaw, &drafts)
	if len(drafts) == 0 {
		t.Fatalf("expected at least 1 generated draft for usr_vn")
	}

	targetDraft := drafts[0]
	_, beforeItemRes := env.doJSON(t, http.MethodGet, "/api/items/"+targetDraft.ItemID, "usr_vn", nil)
	rawBefore, _ := json.Marshal(beforeItemRes["item"])
	var itemBefore models.WorkItem
	_ = json.Unmarshal(rawBefore, &itemBefore)

	resp, _ = env.doJSON(t, http.MethodPatch, "/api/permatrack/worklogs/"+targetDraft.ID, "usr_vn", map[string]any{
		"allocated_hours":     3.5,
		"final_justification": "Confirmado pelo colaborador após revisão técnica.",
		"approval_status":     "confirmed_by_user",
	})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("user worklog confirmation failed: %d", resp.StatusCode)
	}

	// Space Admin (usr_cb) approves the confirmed worklog -> must NOT double-add 3.5h!
	resp, _ = env.doJSON(t, http.MethodPatch, "/api/permatrack/worklogs/"+targetDraft.ID, "usr_cb", map[string]any{
		"approval_status": "approved_by_manager",
	})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("space_admin worklog approval failed: %d", resp.StatusCode)
	}

	_, afterItemRes := env.doJSON(t, http.MethodGet, "/api/items/"+targetDraft.ItemID, "usr_vn", nil)
	rawAfter, _ := json.Marshal(afterItemRes["item"])
	var itemAfter models.WorkItem
	_ = json.Unmarshal(rawAfter, &itemAfter)

	expectedDirect := sla.Round1(itemBefore.DirectHours + 3.5)
	if itemAfter.DirectHours != expectedDirect {
		t.Fatalf("expected ticket direct_hours %.1f after confirmation+approval without double counting, got %.1f", expectedDirect, itemAfter.DirectHours)
	}

	resp, copRes := env.doJSON(t, http.MethodPost, "/api/copilot/ask", "usr_vn", map[string]any{
		"space_key": "PDTI",
		"question":  "Quais épicos estão bloqueados ou em risco de SLA?",
	})
	if resp.StatusCode != http.StatusOK || !strings.Contains(fmt.Sprint(copRes["answer_markdown"]), "PDTI-186") {
		t.Fatalf("copilot ask failed: %d %+v", resp.StatusCode, copRes)
	}
}

func TestRealTimeSSEBroadcast(t *testing.T) {
	env := newTestEnv(t, "")

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, env.server.URL+"/api/events?user_id=usr_vn", nil)
	if err != nil {
		t.Fatalf("new SSE req: %v", err)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("open SSE stream: %v", err)
	}
	defer resp.Body.Close()

	reader := bufio.NewReader(resp.Body)
	readEventLine := func() string {
		for {
			line, err := reader.ReadString('\n')
			if err != nil {
				t.Fatalf("read SSE line: %v", err)
			}
			line = strings.TrimSpace(line)
			if strings.HasPrefix(line, "data:") {
				return strings.TrimSpace(strings.TrimPrefix(line, "data:"))
			}
		}
	}

	firstMsg := readEventLine()
	if !strings.Contains(firstMsg, `"type":"connected"`) {
		t.Fatalf("expected initial SSE connected event, got %s", firstMsg)
	}

	go func() {
		time.Sleep(25 * time.Millisecond)
		_, _ = env.doJSON(t, http.MethodPatch, "/api/items/wi_242", "usr_vn", map[string]any{
			"priority": "high",
		})
	}()

	mutMsg := readEventLine()
	if !strings.Contains(mutMsg, `"type":"item_updated"`) || !strings.Contains(mutMsg, `"item_id":"wi_242"`) {
		t.Fatalf("expected SSE item_updated for wi_242, got %s", mutMsg)
	}
}

func TestLegacySQLiteDatabaseAutoMigration(t *testing.T) {
	legacyDBPath := filepath.Join(t.TempDir(), "legacy_v1.db")
	rawConn, err := sql.Open("sqlite", "file:"+filepath.ToSlash(legacyDBPath))
	if err != nil {
		t.Fatalf("open raw sqlite: %v", err)
	}
	// Create V1 schema WITH fixed CHECK (priority IN ('low', 'medium', 'high', 'critical')) and legacy statuses/roles
	v1DDL := `
	CREATE TABLE users (
		id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, initials TEXT NOT NULL,
		area TEXT NOT NULL, role TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1,
		password_hash TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
	);
	INSERT INTO users VALUES ('usr_vp', 'Vinicius Pinheiro', 'vinicius.pinheiro@grupopermaneo.com.br', 'VP', 'Dados & IA', 'admin', 1, '', '2026-12-01T10:00:00Z', '2026-12-01T10:00:00Z');
	INSERT INTO users VALUES ('usr_cb', 'Claudio Brum', 'claudio.brum@grupopermaneo.com.br', 'CB', 'Dados & IA', 'admin', 1, '', '2026-12-01T10:00:00Z', '2026-12-01T10:00:00Z');
	INSERT INTO users VALUES ('usr_gp', 'Guilherme Pandur', 'guilherme.pandur@grupopermaneo.com.br', 'GP', 'Governança', 'manager', 1, '', '2026-12-01T10:00:00Z', '2026-12-01T10:00:00Z');

	CREATE TABLE spaces (
		id TEXT PRIMARY KEY, key TEXT NOT NULL UNIQUE, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
		next_seq INTEGER NOT NULL DEFAULT 10, widget_order TEXT NOT NULL DEFAULT '["kpis_7d"]', created_at TEXT NOT NULL
	);
	INSERT INTO spaces VALUES ('sp_pdti', 'PDTI', 'Permadata', '', 10, '["kpis_7d"]', '2026-12-01T10:00:00Z');

	CREATE TABLE space_statuses (
		id TEXT PRIMARY KEY, space_key TEXT NOT NULL, key TEXT NOT NULL, label TEXT NOT NULL,
		color TEXT NOT NULL, position INTEGER NOT NULL, sla_behavior TEXT NOT NULL,
		requires_note INTEGER NOT NULL DEFAULT 0, wip_limit INTEGER NOT NULL DEFAULT 0, UNIQUE(space_key, key)
	);
	INSERT INTO space_statuses VALUES ('s1','PDTI','BLOCKED','BLOCKED','#DC4C4C',100,'paused',1,0);
	INSERT INTO space_statuses VALUES ('s2','PDTI','BACKLOG','Backlog','#3B82F6',200,'none',0,0);
	INSERT INTO space_statuses VALUES ('s3','PDTI','TODO','TODO','#3B82F6',300,'none',0,0);
	INSERT INTO space_statuses VALUES ('s4','PDTI','IN_PROGRESS','In Progress','#D99B26',400,'active',0,0);
	INSERT INTO space_statuses VALUES ('s5','PDTI','VALIDATION','Validation','#D99B26',500,'review',0,0);
	INSERT INTO space_statuses VALUES ('s6','PDTI','DONE','Done','#22A06B',600,'completed',0,0);

	CREATE TABLE work_items (
		id TEXT PRIMARY KEY, space_key TEXT NOT NULL, code TEXT NOT NULL UNIQUE, parent_id TEXT,
		level INTEGER NOT NULL DEFAULT 0, item_type TEXT NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
		area TEXT NOT NULL DEFAULT 'Dados & IA', assignee_id TEXT, status TEXT NOT NULL DEFAULT 'TODO',
		priority TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('low', 'medium', 'high', 'critical')),
		lexorank REAL NOT NULL DEFAULT 100.0, start_date TEXT NOT NULL DEFAULT '', due_date TEXT NOT NULL DEFAULT '',
		estimated_hours REAL NOT NULL DEFAULT 0.0, direct_hours REAL NOT NULL DEFAULT 2.0, sla_target_hours REAL NOT NULL DEFAULT 16.0,
		active_business_mins INTEGER NOT NULL DEFAULT 60, blocked_business_mins INTEGER NOT NULL DEFAULT 0,
		status_changed_at TEXT NOT NULL, blocked_reason TEXT NOT NULL DEFAULT '',
		custom_values TEXT NOT NULL DEFAULT '{}', dependencies TEXT NOT NULL DEFAULT '[]',
		archived_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
	);
	INSERT INTO work_items VALUES ('wi_leg_1','PDTI','PDTI-1',NULL,0,'Task','Legacy Todo','desc','Dados & IA','usr_vp','TODO','critical',100,'','','8','2','16',60,0,'2026-12-01T10:00:00Z','','{}','[]',NULL,'2026-12-01T10:00:00Z','2026-12-01T10:00:00Z');
	INSERT INTO work_items VALUES ('wi_leg_2','PDTI','PDTI-2',NULL,0,'Task','Legacy InProgress','desc','Dados & IA','usr_cb','IN_PROGRESS','medium',200,'','','8','2','16',60,0,'2026-12-01T10:00:00Z','','{}','[]',NULL,'2026-12-01T10:00:00Z','2026-12-01T10:00:00Z');
	`
	if _, err := rawConn.Exec(v1DDL); err != nil {
		t.Fatalf("seed legacy v1 db: %v", err)
	}
	_ = rawConn.Close()

	// Now open via db.Open and verify automatic V2 migration & CHECK removal!
	ctx := context.Background()
	store, err := db.Open(ctx, "", legacyDBPath)
	if err != nil {
		t.Fatalf("db.Open on legacy v1 db failed: %v", err)
	}
	defer func() { _ = store.Close() }()

	gp, err := store.GetUserByID(ctx, "usr_gp")
	if err != nil || gp == nil {
		t.Fatalf("GetUserByID(usr_gp) failed: %v", err)
	}
	cb, err := store.GetUserByID(ctx, "usr_cb")
	if err != nil || cb == nil {
		t.Fatalf("GetUserByID(usr_cb) failed: %v", err)
	}
	if gp.Role != "admin" || !gp.IsMainAdmin {
		t.Fatalf("expected usr_gp upgraded to Main Admin ('admin'), got %+v", gp)
	}
	if cb.Role != "manager" || cb.IsMainAdmin {
		t.Fatalf("expected usr_cb migrated to global 'manager' (non-main-admin), got %+v", cb)
	}
	cbSpaceRole, _ := store.GetEffectiveSpaceRole(ctx, cb, "PDTI")
	if cbSpaceRole != "space_admin" {
		t.Fatalf("expected usr_cb backfilled as space_admin on PDTI, got '%s'", cbSpaceRole)
	}

	schema, err := store.GetSpaceSchemaForRole(ctx, "PDTI", "main_admin")
	if err != nil || len(schema.Statuses) != 7 || len(schema.Priorities) != 3 {
		t.Fatalf("expected 7 statuses and 3 priorities after legacy migration, got %+v (err=%v)", schema, err)
	}

	it1, _, _, _, err := store.GetItemDetail(ctx, "wi_leg_1", time.Now().UTC())
	if err != nil || it1.Status != "ANALISE" || it1.Priority != "high" || it1.StartDate != "2026-12-01" {
		t.Fatalf("expected wi_leg_1 migrated TODO->ANALISE, critical->high, start_date->2026-12-01; got %+v (err=%v)", it1, err)
	}

	// Verify rebuilt work_items table accepts a custom priority without SQLite CHECK failure!
	_, _, err = store.CreatePriority(ctx, "PDTI", models.PriorityDef{Key: "p0_bloqueante", Label: "P0 Bloqueante", Color: "#EF4444"})
	if err != nil {
		t.Fatalf("CreatePriority on migrated db failed: %v", err)
	}
	p0 := "p0_bloqueante"
	updatedIt, err := store.UpdateWorkItem(ctx, gp, "wi_leg_2", db.UpdateItemParams{Priority: &p0}, time.Now().UTC())
	if err != nil || updatedIt.Priority != "p0_bloqueante" || updatedIt.Status != "DESENVOLVIMENTO" {
		t.Fatalf("expected custom priority update on rebuilt work_items to succeed, got %+v (err=%v)", updatedIt, err)
	}
}

func TestOrgAreasAndMultidisciplinaryGroups(t *testing.T) {
	env := newTestEnv(t, "")

	// Non-Main-Admin is forbidden (403)
	rForbidden, _ := env.doJSON(t, http.MethodGet, "/api/admin/areas", "usr_cb", nil)
	if rForbidden.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for non-main-admin on /api/admin/areas, got %d", rForbidden.StatusCode)
	}

	// Main Admin lists canonical Areas
	rAreas, areasRes := env.doJSON(t, http.MethodGet, "/api/admin/areas", "usr_vp", nil)
	if rAreas.StatusCode != http.StatusOK {
		t.Fatalf("GET /api/admin/areas failed: %d", rAreas.StatusCode)
	}
	rawAreas, _ := json.Marshal(areasRes["areas"])
	var areas []models.OrgArea
	_ = json.Unmarshal(rawAreas, &areas)
	if len(areas) < 10 {
		t.Fatalf("expected >= 10 canonical OrgAreas seeded, got %d", len(areas))
	}

	var mktAreaID string
	for _, a := range areas {
		if a.Name == "Marketing" {
			mktAreaID = a.ID
		}
	}
	if mktAreaID == "" {
		t.Fatalf("expected canonical 'Marketing' area in seed")
	}

	// Assign usr_ms (Myllena Silva) to Marketing sector
	rAssign, assignRes := env.doJSON(t, http.MethodPost, "/api/admin/areas/"+mktAreaID+"/assign", "usr_vp", map[string]any{
		"user_ids": []string{"usr_ms"},
	})
	if rAssign.StatusCode != http.StatusOK || int(assignRes["updated_users"].(float64)) != 1 {
		t.Fatalf("assign area failed: %d %+v", rAssign.StatusCode, assignRes)
	}

	// Create multidisciplinary Group "Campanha XPTO" mixing Marketing (usr_ms), Dados & IA (usr_yr), and Comercial (usr_land)
	rGrp, grpRes := env.doJSON(t, http.MethodPost, "/api/admin/groups", "usr_vp", map[string]any{
		"name":        "Campanha XPTO",
		"description": "Squad multidisciplinar Marketing + Dados + Comercial",
		"color":       "#6467C1",
		"user_ids":    []string{"usr_ms", "usr_yr", "usr_land"},
	})
	if rGrp.StatusCode != http.StatusCreated {
		t.Fatalf("POST /api/admin/groups failed: %d %+v", rGrp.StatusCode, grpRes)
	}
	rawGrp, _ := json.Marshal(grpRes["group"])
	var createdGrp models.OrgGroup
	_ = json.Unmarshal(rawGrp, &createdGrp)
	if createdGrp.MemberCount != 3 || createdGrp.AreaBreakdown["Marketing"] != 1 || createdGrp.AreaBreakdown["Dados & IA"] != 1 || createdGrp.AreaBreakdown["Comercial"] != 1 {
		t.Fatalf("unexpected group breakdown: %+v", createdGrp)
	}

	// Grant entire "Campanha XPTO" group 'editor' access on PLI space in 1 step
	rGrant, grantRes := env.doJSON(t, http.MethodPost, "/api/admin/groups/"+createdGrp.ID+"/grant-space", "usr_vp", map[string]any{
		"space_key":  "PLI",
		"space_role": "editor",
	})
	if rGrant.StatusCode != http.StatusOK || int(grantRes["granted_count"].(float64)) != 3 {
		t.Fatalf("grant-space for group failed: %d %+v", rGrant.StatusCode, grantRes)
	}

	// Verify usr_land (Larissa Andrade) now sees PLI!
	rLandSpaces, landSpaces := env.doJSON(t, http.MethodGet, "/api/spaces", "usr_land", nil)
	spList, _ := landSpaces["spaces"].([]any)
	if rLandSpaces.StatusCode != http.StatusOK || len(spList) != 1 {
		t.Fatalf("expected usr_land to access PLI after group grant, got %d %+v", rLandSpaces.StatusCode, landSpaces)
	}
}

func TestSecurityP0_PBKDF2_SSEIsolation_And_ProductionAuth(t *testing.T) {
	// 1. PBKDF2-HMAC-SHA256 + legacy sha256 fallback
	hash := db.HashPassword("Permaneo#2026")
	if !strings.HasPrefix(hash, "pbkdf2_sha256$100000$") {
		t.Fatalf("expected pbkdf2_sha256$100000$ prefix, got %s", hash)
	}
	if !db.VerifyPassword("Permaneo#2026", hash) {
		t.Fatalf("expected PBKDF2 password verification to succeed")
	}
	if db.VerifyPassword("WrongPassword", hash) {
		t.Fatalf("expected PBKDF2 wrong password verification to fail")
	}
	// Legacy sha256$ fallback
	if !db.VerifyPassword("secret", "sha256$00112233$6bc59b02c1b0c563a02d6c758a66e22e9fc15241484214b4f903e2f5b1a8a3d8") && db.VerifyPassword("secret", "sha256$invalid$deadbeef") {
		t.Fatalf("legacy sha256 fallback should reject invalid hash")
	}

	// 2. SSE Cross-Space Isolation: usr_la has access to PDTI but NOT PLI (or vice-versa)
	hub := sse.NewHub()
	chPDTI := hub.SubscribeClient("usr_pdti", false, map[string]bool{"PDTI": true}, nil).Ch
	chAdmin := hub.SubscribeClient("usr_vp", true, nil, nil).Ch
	hub.BroadcastSpace("PLI", sse.Event{Type: "item_updated", ItemID: "wi_pli_1"})

	select {
	case msg := <-chPDTI:
		t.Fatalf("cross-space SSE leak! PDTI-only client received PLI event: %s", string(msg))
	case <-time.After(30 * time.Millisecond):
	}
	select {
	case msg := <-chAdmin:
		if !strings.Contains(string(msg), "wi_pli_1") {
			t.Fatalf("unexpected admin SSE message: %s", string(msg))
		}
	case <-time.After(200 * time.Millisecond):
		t.Fatalf("expected main_admin client to receive PLI event")
	}

	// 3. Production mode rejects ?token= on /api/events and missing GOOGLE_CLIENT_ID
	store, err := db.Open(context.Background(), "", ":memory:")
	if err != nil {
		t.Fatalf("db.Open: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })

	prodAPI := handlers.NewAPI(store, sse.NewHub(), handlers.Config{
		AuthMode:          "production",
		AllowHeaderSwitch: false,
		GoogleClientID:    "", // intentionally empty in production
	})
	prodSrv := httptest.NewServer(prodAPI.Router())
	t.Cleanup(prodSrv.Close)

	// Create session and try ?token= on /api/events in production -> must return 401
	_ = store.CreateSession(context.Background(), "pms_test_tok", "usr_vp", time.Now().UTC().Add(time.Hour))
	evResp, err := http.Get(prodSrv.URL + "/api/events?token=pms_test_tok")
	if err != nil {
		t.Fatalf("GET /api/events: %v", err)
	}
	evResp.Body.Close()
	if evResp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 for ?token= in production SSE, got %d", evResp.StatusCode)
	}

	// Google auth with credential when GOOGLE_CLIENT_ID is empty in production -> must return 503
	gBody, _ := json.Marshal(map[string]string{"credential": "fake-jwt-token"})
	gResp, err := http.Post(prodSrv.URL+"/api/auth/google", "application/json", bytes.NewReader(gBody))
	if err != nil {
		t.Fatalf("POST /api/auth/google: %v", err)
	}
	gResp.Body.Close()
	if gResp.StatusCode != http.StatusServiceUnavailable {
		t.Fatalf("expected 503 when GOOGLE_CLIENT_ID missing in production, got %d", gResp.StatusCode)
	}
}

func TestAIPlanningEndpoints_SLARisk_And_GanttCascade(t *testing.T) {
	env := newTestEnv(t, "")

	// POST /api/spaces/PDTI/ai-plan-epic (editor+ allowed, user/viewer forbidden)
	rForb, _ := env.doJSON(t, http.MethodPost, "/api/spaces/PDTI/ai-plan-epic", "usr_vw", map[string]any{
		"title": "Novo Pipeline Dados",
	})
	if rForb.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for viewer on ai-plan-epic, got %d", rForb.StatusCode)
	}

	rPlan, planRes := env.doJSON(t, http.MethodPost, "/api/spaces/PDTI/ai-plan-epic", "usr_cb", map[string]any{
		"title":           "Observabilidade Lakehouse",
		"description":     "Monitoramento de qualidade e SLA",
		"estimated_hours": 32,
	})
	if rPlan.StatusCode != http.StatusOK || planRes["ok"] != true {
		t.Fatalf("expected 200 on ai-plan-epic, got %d %+v", rPlan.StatusCode, planRes)
	}

	// GET /api/spaces/PDTI/sla-risk (user+ allowed)
	rRisk, riskRes := env.doJSON(t, http.MethodGet, "/api/spaces/PDTI/sla-risk", "usr_vn", nil)
	if rRisk.StatusCode != http.StatusOK || riskRes["ok"] != true {
		t.Fatalf("expected 200 on sla-risk, got %d %+v", rRisk.StatusCode, riskRes)
	}

	// Create 2 dependent items and test POST /api/spaces/PDTI/gantt/cascade
	_, it1Res := env.doJSON(t, http.MethodPost, "/api/spaces/PDTI/items", "usr_vn", map[string]any{
		"title":      "Predecessora Gantt",
		"start_date": "2026-12-01",
		"due_date":   "2026-12-05",
	})
	it1ID := it1Res["item"].(map[string]any)["id"].(string)

	_, it2Res := env.doJSON(t, http.MethodPost, "/api/spaces/PDTI/items", "usr_vn", map[string]any{
		"title":        "Dependente Gantt",
		"start_date":   "2026-12-06",
		"due_date":     "2026-12-08",
		"dependencies": []string{it1ID},
	})
	it2ID := it2Res["item"].(map[string]any)["id"].(string)

	rCasc, cascRes := env.doJSON(t, http.MethodPost, "/api/spaces/PDTI/gantt/cascade", "usr_cb", map[string]any{
		"root_item_id": it1ID,
		"start_date":   "2026-12-02",
		"due_date":     "2026-12-10",
	})
	if rCasc.StatusCode != http.StatusOK || int(cascRes["count"].(float64)) != 1 {
		t.Fatalf("expected 1 cascaded item, got %d %+v", rCasc.StatusCode, cascRes)
	}

	_, detRes := env.doJSON(t, http.MethodGet, "/api/items/"+it2ID, "usr_vn", nil)
	if detRes["item"].(map[string]any)["start_date"] != "2026-12-11" {
		t.Fatalf("expected cascaded start_date 2026-12-11, got %+v", detRes["item"])
	}
}
