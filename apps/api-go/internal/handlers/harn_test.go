package handlers_test

import (
	"bytes"
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"math/big"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/permaneo/permaplan-api/internal/db"
	"github.com/permaneo/permaplan-api/internal/handlers"
	"github.com/permaneo/permaplan-api/internal/models"
	"github.com/permaneo/permaplan-api/internal/sla"
	"github.com/permaneo/permaplan-api/internal/sse"
)

func newHarnTestEnv(t *testing.T, iaURL, jwksURL, tokenInfoURL, googleClientID, webhookToken string) *testEnv {
	t.Helper()
	dbFile := filepath.Join(t.TempDir(), "test_harn_sandbox.db")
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
		now:   time.Date(2026, 4, 15, 14, 0, 0, 0, time.UTC),
	}

	cfg := handlers.Config{
		AuthMode:           "development",
		AllowHeaderSwitch:  true,
		DefaultDevUserID:   "usr_vp",
		IAServiceURL:       iaURL,
		GoogleClientID:     googleClientID,
		GoogleTokenInfoURL: tokenInfoURL,
		GoogleJWKSURL:      jwksURL,
		WebhookToken:       webhookToken,
		CORSOrigins: []string{
			"http://localhost:5173",
			"http://localhost:5174",
			"http://127.0.0.1:5174",
			"http://localhost:8081",
			"http://127.0.0.1:8081",
		},
		NowFn: env.getNow,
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

func doReqWithHeaders(t *testing.T, url, method string, headers map[string]string, body any) (*http.Response, map[string]any) {
	t.Helper()
	var reader *bytes.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatalf("marshal body: %v", err)
		}
		reader = bytes.NewReader(raw)
	} else {
		reader = bytes.NewReader(nil)
	}
	req, err := http.NewRequest(method, url, reader)
	if err != nil {
		t.Fatalf("new req: %v", err)
	}
	req.Header.Set("Content-Type", "application/json")
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("do req %s %s: %v", method, url, err)
	}
	defer resp.Body.Close()
	out := map[string]any{}
	_ = json.NewDecoder(resp.Body).Decode(&out)
	return resp, out
}

func signTestRS256JWT(t *testing.T, priv *rsa.PrivateKey, kid string, claims map[string]any) string {
	t.Helper()
	hdrBytes, _ := json.Marshal(map[string]string{
		"alg": "RS256",
		"typ": "JWT",
		"kid": kid,
	})
	claimsBytes, _ := json.Marshal(claims)
	h64 := base64.RawURLEncoding.EncodeToString(hdrBytes)
	p64 := base64.RawURLEncoding.EncodeToString(claimsBytes)
	signingInput := h64 + "." + p64
	digest := sha256.Sum256([]byte(signingInput))
	sig, err := rsa.SignPKCS1v15(rand.Reader, priv, crypto.SHA256, digest[:])
	if err != nil {
		t.Fatalf("sign jwt: %v", err)
	}
	return signingInput + "." + base64.RawURLEncoding.EncodeToString(sig)
}

func TestF1_CopilotAskAndApplyActionsWithZeroTrust(t *testing.T) {
	env := newHarnTestEnv(t, "", "", "", "", "")

	// 1. Ask copilot in N0 deterministic fallback to create an Epic + tasks across areas
	resp, askRes := env.doJSON(t, http.MethodPost, "/api/copilot/ask", "usr_vp", map[string]any{
		"space_key": "PDTI",
		"question":  "Crie o épico Campanha XPTO e quebre em tarefas para Marketing, Dados & IA e Comercial",
	})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("POST /api/copilot/ask failed: %d %+v", resp.StatusCode, askRes)
	}
	if _, hasSpend := askRes["spend_24h"]; !hasSpend {
		t.Fatalf("expected spend_24h in copilot ask response: %+v", askRes)
	}
	rawActions, _ := json.Marshal(askRes["proposed_actions"])
	var proposed []models.ProposedAction
	if err := json.Unmarshal(rawActions, &proposed); err != nil {
		t.Fatalf("unmarshal proposed_actions: %v", err)
	}
	if len(proposed) < 3 {
		t.Fatalf("expected Epic + child tasks proposed_actions, got %d: %+v", len(proposed), proposed)
	}
	if proposed[0].ActionType != "create_item" || proposed[0].ItemType != "Epic" {
		t.Fatalf("expected first action to create Epic, got %+v", proposed[0])
	}
	if proposed[1].ParentRef != proposed[0].ID {
		t.Fatalf("expected child action parent_ref=%s, got %s", proposed[0].ID, proposed[1].ParentRef)
	}

	// 2. Apply actions including parent_ref linking + move_status + assign_user
	applyActions := append([]models.ProposedAction{}, proposed...)
	// Also test moving a newly created child task via parent_ref/act id? Let's test move_status on first created item after applying
	resp, applyRes := env.doJSON(t, http.MethodPost, "/api/copilot/apply-actions", "usr_vp", map[string]any{
		"space_key": "PDTI",
		"actions":   applyActions,
	})
	if resp.StatusCode != http.StatusOK || applyRes["ok"] != true {
		t.Fatalf("POST /api/copilot/apply-actions failed: %d %+v", resp.StatusCode, applyRes)
	}
	rawCreated, _ := json.Marshal(applyRes["created_items"])
	var created []*models.WorkItem
	_ = json.Unmarshal(rawCreated, &created)
	if len(created) != len(applyActions) {
		t.Fatalf("expected %d created_items, got %d", len(applyActions), len(created))
	}
	epicID := created[0].ID
	for i := 1; i < len(created); i++ {
		if created[i].ParentID == nil || *created[i].ParentID != epicID {
			t.Fatalf("expected child %s to link to epic %s, got parent_id=%v", created[i].Code, epicID, created[i].ParentID)
		}
	}

	// Test move_status and assign_user on created child task
	childCode := created[1].Code
	resp, updRes := env.doJSON(t, http.MethodPost, "/api/copilot/apply-actions", "usr_vp", map[string]any{
		"space_key": "PDTI",
		"actions": []models.ProposedAction{
			{ID: "mv_1", ActionType: "move_status", SpaceKey: "PDTI", ItemCode: childCode, Status: "DESENVOLVIMENTO", Reason: "Iniciando sprint"},
			{ID: "as_1", ActionType: "assign_user", SpaceKey: "PDTI", ItemCode: childCode, AssigneeID: "usr_gp"},
		},
	})
	if resp.StatusCode != http.StatusOK || updRes["ok"] != true {
		t.Fatalf("apply move_status/assign_user failed: %d %+v", resp.StatusCode, updRes)
	}
	rawUpdated, _ := json.Marshal(updRes["updated_items"])
	var updated []*models.WorkItem
	_ = json.Unmarshal(rawUpdated, &updated)
	if len(updated) != 2 || updated[0].Status != "DESENVOLVIMENTO" || updated[1].AssigneeID != "usr_gp" {
		t.Fatalf("unexpected updated_items: %+v", updated)
	}

	// 3. Zero-Trust 403: Create a user restricted strictly to PDTI and try applying action to PLI
	_, newUserRes := env.doJSON(t, http.MethodPost, "/api/admin/users", "usr_vp", map[string]any{
		"name":  "Analista Somente PDTI",
		"email": "somente.pdti@grupopermaneo.com.br",
		"area":  "Dados & IA",
		"role":  "viewer",
	})
	restrictedUID, _ := newUserRes["id"].(string)
	env.doJSON(t, http.MethodPost, "/api/spaces/PDTI/members", "usr_vp", map[string]any{
		"email":      "somente.pdti@grupopermaneo.com.br",
		"space_role": "user",
	})

	resp, errRes := env.doJSON(t, http.MethodPost, "/api/copilot/apply-actions", restrictedUID, map[string]any{
		"space_key": "PLI",
		"actions": []models.ProposedAction{
			{ID: "act_unauth", ActionType: "create_item", SpaceKey: "PLI", Title: "Tentativa indevida em PLI", ItemType: "Task"},
		},
	})
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for restricted user applying copilot action on PLI, got %d %+v", resp.StatusCode, errRes)
	}
}

func TestF2_CardPlannerAndApplyPlan(t *testing.T) {
	env := newHarnTestEnv(t, "", "", "", "", "")

	// Create a card in PDTI
	resp, createdRes := env.doJSON(t, http.MethodPost, "/api/spaces/PDTI/items", "usr_vp", map[string]any{
		"item_type":       "Task",
		"title":           "Exportador Executivo de Timesheet",
		"description":     "Exportar dados de `permatrack_worklogs` para CSV",
		"area":            "Dados & IA",
		"assignee_id":     "usr_vp",
		"status":          "ANALISE",
		"estimated_hours": 10.0,
	})
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("create card failed: %d %+v", resp.StatusCode, createdRes)
	}
	itemID, _ := createdRes["id"].(string)

	// 1. Plan without mutating
	resp, planRes := env.doJSON(t, http.MethodPost, "/api/items/"+itemID+"/plan", "usr_vp", nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("POST /api/items/{id}/plan failed: %d %+v", resp.StatusCode, planRes)
	}
	rawPlan, _ := json.Marshal(planRes)
	var plan models.CardPlanResponse
	if err := json.Unmarshal(rawPlan, &plan); err != nil {
		t.Fatalf("unmarshal CardPlanResponse: %v", err)
	}
	if plan.RefinedDescription == "" || len(plan.AcceptanceCriteria) == 0 || len(plan.SuggestedSubtasks) == 0 || len(plan.SuggestedTouches) == 0 {
		t.Fatalf("incomplete CardPlanResponse: %+v", plan)
	}

	// Ensure card was NOT mutated yet
	_, detailBefore := env.doJSON(t, http.MethodGet, "/api/items/"+itemID, "usr_vp", nil)
	subBefore, _ := detailBefore["subtasks"].([]any)
	if len(subBefore) != 0 {
		t.Fatalf("plan endpoint must not mutate DB, found %d subtasks", len(subBefore))
	}

	// 2. Apply plan -> updates description with DoD + Touches and creates subtasks with parent_id = itemID
	resp, appliedRes := env.doJSON(t, http.MethodPost, "/api/items/"+itemID+"/apply-plan", "usr_vp", map[string]any{
		"refined_description": plan.RefinedDescription,
		"acceptance_criteria": plan.AcceptanceCriteria,
		"suggested_touches":   []string{"permatrack_worklogs", "export_timesheet"},
		"subtasks":            plan.SuggestedSubtasks,
	})
	if resp.StatusCode != http.StatusOK || appliedRes["ok"] != true {
		t.Fatalf("POST /api/items/{id}/apply-plan failed: %d %+v", resp.StatusCode, appliedRes)
	}
	rawItem, _ := json.Marshal(appliedRes["item"])
	var updatedItem models.WorkItem
	_ = json.Unmarshal(rawItem, &updatedItem)
	if !strings.Contains(updatedItem.Description, "### Definition of Done") || !strings.Contains(updatedItem.Description, "- [ ] ") {
		t.Fatalf("expected Definition of Done checklist in description, got: %s", updatedItem.Description)
	}
	if !strings.Contains(updatedItem.Description, "`permatrack_worklogs`") {
		t.Fatalf("expected touches in description, got: %s", updatedItem.Description)
	}

	rawSubs, _ := json.Marshal(appliedRes["created_subtasks"])
	var createdSubs []*models.WorkItem
	_ = json.Unmarshal(rawSubs, &createdSubs)
	if len(createdSubs) != len(plan.SuggestedSubtasks) {
		t.Fatalf("expected %d created subtasks, got %d", len(plan.SuggestedSubtasks), len(createdSubs))
	}
	for _, st := range createdSubs {
		if st.ParentID == nil || *st.ParentID != itemID {
			t.Fatalf("expected subtask parent_id=%s, got %v", itemID, st.ParentID)
		}
	}
}

func TestF3_CombinedBoardMultiSpaceGroupAndZeroTrust403(t *testing.T) {
	env := newHarnTestEnv(t, "", "", "", "", "")

	// Create a multidisciplinary group with usr_vp (Dados & IA)
	resp, grpRes := env.doJSON(t, http.MethodPost, "/api/admin/groups", "usr_vp", map[string]any{
		"name":        "Squad Campanha Harn",
		"description": "Grupo multidisciplinar de teste",
		"color":       "#6467C1",
		"user_ids":    []string{"usr_vp"},
	})
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("create org group failed: %d %+v", resp.StatusCode, grpRes)
	}
	groupID, _ := grpRes["id"].(string)

	// Main Admin queries combined board across PDTI,PLI with group_id
	resp, combRes := env.doJSON(t, http.MethodGet, "/api/spaces/combined/items?space_keys=PDTI,PLI&group_id="+groupID, "usr_vp", nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET /api/spaces/combined/items failed: %d %+v", resp.StatusCode, combRes)
	}
	rawSpaces, _ := json.Marshal(combRes["spaces_included"])
	var spacesInc []map[string]any
	_ = json.Unmarshal(rawSpaces, &spacesInc)
	if len(spacesInc) != 2 {
		t.Fatalf("expected 2 spaces_included (PDTI, PLI), got %d: %+v", len(spacesInc), spacesInc)
	}
	if combRes["group_applied"] == nil {
		t.Fatalf("expected group_applied to be populated")
	}
	rawItems, _ := json.Marshal(combRes["items"])
	var combItems []*models.WorkItem
	_ = json.Unmarshal(rawItems, &combItems)
	for _, it := range combItems {
		if it.SpaceName == "" {
			t.Fatalf("expected SpaceName populated on combined item %s", it.Code)
		}
	}

	// Zero-Trust isolation: user with access ONLY to PDTI
	_, uRes := env.doJSON(t, http.MethodPost, "/api/admin/users", "usr_vp", map[string]any{
		"name":  "Usuário Restrito PDTI",
		"email": "restrito.combined@grupopermaneo.com.br",
		"area":  "Dados & IA",
		"role":  "viewer",
	})
	restrictedID, _ := uRes["id"].(string)
	env.doJSON(t, http.MethodPost, "/api/spaces/PDTI/members", "usr_vp", map[string]any{
		"email":      "restrito.combined@grupopermaneo.com.br",
		"space_role": "user",
	})

	// Requesting explicitly ONLY PLI -> 403 Forbidden (Zero-Trust!)
	resp, errRes := env.doJSON(t, http.MethodGet, "/api/spaces/combined/items?space_keys=PLI", restrictedID, nil)
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 when requesting unauthorized space_keys=PLI, got %d %+v", resp.StatusCode, errRes)
	}

	// Requesting PDTI,PLI -> intersected strictly to PDTI (zero leak of PLI items!)
	resp, interRes := env.doJSON(t, http.MethodGet, "/api/spaces/combined/items?space_keys=PDTI,PLI", restrictedID, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 on intersected combined board, got %d %+v", resp.StatusCode, interRes)
	}
	rawInterSpaces, _ := json.Marshal(interRes["spaces_included"])
	var interSpaces []map[string]any
	_ = json.Unmarshal(rawInterSpaces, &interSpaces)
	if len(interSpaces) != 1 || interSpaces[0]["key"] != "PDTI" {
		t.Fatalf("expected strictly PDTI in spaces_included, got %+v", interSpaces)
	}
	rawInterItems, _ := json.Marshal(interRes["items"])
	var interItems []*models.WorkItem
	_ = json.Unmarshal(rawInterItems, &interItems)
	for _, it := range interItems {
		if it.SpaceKey != "PDTI" {
			t.Fatalf("ZERO-TRUST LEAK: restricted user saw item %s from space %s", it.Code, it.SpaceKey)
		}
	}
}

func TestF4_ConflictDetectionResourceCollisionAndAssigneeOverload(t *testing.T) {
	// Unit test ExtractTouches + DetectConflicts directly
	touches := sla.ExtractTouches(
		"Refatorar `mart_transacao` e internal/sla/predict.go",
		"Atualiza permatrack_worklogs e dbt_gold_revenue.sql",
		map[string]any{"touches": []string{"shared_gateway"}},
	)
	expectedSet := map[string]bool{}
	for _, tok := range touches {
		expectedSet[tok] = true
	}
	for _, want := range []string{"shared_gateway", "mart_transacao", "internal/sla/predict.go", "permatrack_worklogs", "dbt_gold_revenue.sql"} {
		if !expectedSet[want] {
			t.Fatalf("ExtractTouches missing '%s'; got %+v", want, touches)
		}
	}

	items := []*models.WorkItem{
		{ID: "i1", Code: "PDTI-901", Title: "Alterar `dbt_gold_revenue`", Status: "DESENVOLVIMENTO", AssigneeID: "u1", AssigneeName: "Alice", EstimatedHours: 8},
		{ID: "i2", Code: "PDTI-902", Title: "Corrigir dbt_gold_revenue", Status: "DESENVOLVIMENTO", AssigneeID: "u1", AssigneeName: "Alice", EstimatedHours: 8},
		{ID: "i3", Code: "PDTI-903", Title: "Painel KPI", Status: "DESENVOLVIMENTO", AssigneeID: "u1", AssigneeName: "Alice", EstimatedHours: 6},
		{ID: "i4", Code: "PDTI-904", Title: "Pipeline Extra", Status: "DESENVOLVIMENTO", AssigneeID: "u1", AssigneeName: "Alice", EstimatedHours: 6},
		{ID: "i5", Code: "PDTI-905", Title: "Concluído `dbt_gold_revenue`", Status: "DONE", AssigneeID: "u1", AssigneeName: "Alice", EstimatedHours: 4},
	}
	total, collisions, overloads := sla.DetectConflicts(items)
	if collisions < 2 {
		t.Fatalf("expected resource_collision alerts between i1 and i2, got collisions=%d", collisions)
	}
	if overloads < 4 {
		t.Fatalf("expected assignee_overload alerts for 4 active DEV cards (>3 and >24h), got overloads=%d", overloads)
	}
	if total != collisions+overloads {
		t.Fatalf("expected total=%d == collisions+overloads (%d)", total, collisions+overloads)
	}
	if len(items[4].Conflicts) != 0 {
		t.Fatalf("DONE item must not receive active conflict alerts, got %+v", items[4].Conflicts)
	}

	foundCollisionMsg := false
	foundOverloadMsg := false
	for _, c := range items[0].Conflicts {
		if c.Kind == "resource_collision" && strings.Contains(c.Message, "Aguardando PDTI-902: recurso compartilhado (dbt_gold_revenue)") {
			foundCollisionMsg = true
		}
		if c.Kind == "assignee_overload" && strings.Contains(c.Message, "Sobrecarga de responsável: 4 cards ativos simultâneos") {
			foundOverloadMsg = true
		}
	}
	if !foundCollisionMsg || !foundOverloadMsg {
		t.Fatalf("missing expected conflict messages on i1: %+v", items[0].Conflicts)
	}

	// End-to-end verification via GET /api/spaces/PDTI/items
	env := newHarnTestEnv(t, "", "", "", "", "")
	env.doJSON(t, http.MethodPost, "/api/spaces/PDTI/items", "usr_vp", map[string]any{
		"title": "Job A em `mart_faturamento_gold`", "status": "DESENVOLVIMENTO", "assignee_id": "usr_vp", "estimated_hours": 16,
	})
	env.doJSON(t, http.MethodPost, "/api/spaces/PDTI/items", "usr_vp", map[string]any{
		"title": "Job B em `mart_faturamento_gold`", "status": "DESENVOLVIMENTO", "assignee_id": "usr_gp", "estimated_hours": 10,
	})

	resp, listRes := env.doJSON(t, http.MethodGet, "/api/spaces/PDTI/items", "usr_vp", nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET /api/spaces/PDTI/items failed: %d", resp.StatusCode)
	}
	rawFlat, _ := json.Marshal(listRes["flat_items"])
	var flat []*models.WorkItem
	_ = json.Unmarshal(rawFlat, &flat)
	seenHTTPCollision := false
	for _, it := range flat {
		for _, c := range it.Conflicts {
			if c.Kind == "resource_collision" && c.Resource == "mart_faturamento_gold" {
				seenHTTPCollision = true
			}
		}
	}
	if !seenHTTPCollision {
		t.Fatalf("expected resource_collision on mart_faturamento_gold via HTTP GET /api/spaces/PDTI/items")
	}
}

func TestF5_WebhookAgentRunTransitionsLedgerAndPermaTrackWorklog(t *testing.T) {
	const secretToken = "harn_secret_tok_987"
	env := newHarnTestEnv(t, "", "", "", "", secretToken)

	// Create card in PDTI
	resp, cRes := env.doJSON(t, http.MethodPost, "/api/spaces/PDTI/items", "usr_vp", map[string]any{
		"title":       "Validador Determinístico N0",
		"status":      "DESENVOLVIMENTO",
		"assignee_id": "usr_vp",
	})
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("create card failed: %d %+v", resp.StatusCode, cRes)
	}
	itemID, _ := cRes["id"].(string)
	itemCode, _ := cRes["code"].(string)

	// 1. Invalid X-Webhook-Token -> 401
	resp, _ = doReqWithHeaders(t, env.server.URL+"/api/webhooks/agent-run", http.MethodPost, map[string]string{
		"X-Webhook-Token": "wrong_token",
	}, models.AgentRunWebhookRequest{
		ItemCode:  itemCode,
		EventType: "pr_opened",
	})
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 for wrong X-Webhook-Token, got %d", resp.StatusCode)
	}

	// 2. Valid X-Webhook-Token with pr_opened -> moves to HOMOLOGACAO
	resp, openRes := doReqWithHeaders(t, env.server.URL+"/api/webhooks/agent-run", http.MethodPost, map[string]string{
		"X-Webhook-Token": secretToken,
	}, models.AgentRunWebhookRequest{
		ItemCode:     itemCode,
		EventType:    "pr_opened",
		AgentName:    "antigravity-coder",
		Branch:       "harn/pdti-validador",
		PRURL:        "https://github.com/Permaneo-Permadata/permaplan-permatrack/pull/42",
		Commits:      []string{"feat: add deterministic validator"},
		TokensIn:     12000,
		TokensOut:    2400,
		CostUSD:      0.028,
		DurationMins: 60,
		Summary:      "PR aberto para revisão",
	})
	if resp.StatusCode != http.StatusOK || openRes["ok"] != true {
		t.Fatalf("webhook pr_opened failed: %d %+v", resp.StatusCode, openRes)
	}
	rawIt, _ := json.Marshal(openRes["item"])
	var itOpen models.WorkItem
	_ = json.Unmarshal(rawIt, &itOpen)
	if itOpen.Status != "HOMOLOGACAO" {
		t.Fatalf("expected status HOMOLOGACAO after pr_opened, got %s", itOpen.Status)
	}

	// 3. Valid pr_merged -> moves to DONE + updates PermaTrack worklog + records agent_run ledger
	resp, mergedRes := doReqWithHeaders(t, env.server.URL+"/api/webhooks/agent-run", http.MethodPost, map[string]string{
		"X-Webhook-Token": secretToken,
	}, models.AgentRunWebhookRequest{
		ItemID:       itemID,
		EventType:    "pr_merged",
		AgentName:    "antigravity-coder",
		Branch:       "harn/pdti-validador",
		PRURL:        "https://github.com/Permaneo-Permadata/permaplan-permatrack/pull/42",
		Commits:      []string{"feat: add deterministic validator", "test: 100% coverage"},
		TokensIn:     18400,
		TokensOut:    3200,
		CostUSD:      0.042,
		DurationMins: 90,
		Summary:      "Validador N0 implementado e mergeado com testes verdes",
	})
	if resp.StatusCode != http.StatusOK || mergedRes["ok"] != true {
		t.Fatalf("webhook pr_merged failed: %d %+v", resp.StatusCode, mergedRes)
	}
	if mergedRes["ledger_event_id"] == "" {
		t.Fatalf("expected non-empty ledger_event_id")
	}

	rawMergedItem, _ := json.Marshal(mergedRes["item"])
	var itMerged models.WorkItem
	_ = json.Unmarshal(rawMergedItem, &itMerged)
	if itMerged.Status != "DONE" {
		t.Fatalf("expected status DONE after pr_merged, got %s", itMerged.Status)
	}

	rawWL, _ := json.Marshal(mergedRes["worklog"])
	var wl models.Worklog
	_ = json.Unmarshal(rawWL, &wl)
	if wl.ID == "" || wl.AllocatedHours != 1.5 || wl.ApprovalStatus != "draft" {
		t.Fatalf("unexpected worklog created by webhook: %+v", wl)
	}
	if !strings.Contains(wl.AIJustification, "pull/42") || !strings.Contains(wl.AIJustification, "harn/pdti-validador") || !strings.Contains(wl.AIJustification, "0.0420") {
		t.Fatalf("expected factual PR/branch/cost justification, got: %s", wl.AIJustification)
	}

	// Verify agent_run ledger event persisted with payload
	_, detailRes := env.doJSON(t, http.MethodGet, "/api/items/"+itemID, "usr_vp", nil)
	rawLedger, _ := json.Marshal(detailRes["ledger"])
	var ledger []models.LedgerEvent
	_ = json.Unmarshal(rawLedger, &ledger)
	foundAgentRun := false
	for _, ev := range ledger {
		if ev.EventType == "agent_run" && ev.Payload != nil && ev.Payload["branch"] == "harn/pdti-validador" {
			foundAgentRun = true
			break
		}
	}
	if !foundAgentRun {
		t.Fatalf("expected agent_run event in ledger with payload, got %+v", ledger)
	}

	// 4. agent_failed -> moves to BLOCKED with blocked_reason = summary
	resp, failRes := env.doJSON(t, http.MethodPost, "/api/webhooks/agent-run", "usr_vp", models.AgentRunWebhookRequest{
		ItemID:       itemID,
		EventType:    "agent_failed",
		AgentName:    "antigravity-coder",
		DurationMins: 15,
		Summary:      "Falha de migração SQL no staging",
	})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("webhook agent_failed failed: %d %+v", resp.StatusCode, failRes)
	}
	rawFailItem, _ := json.Marshal(failRes["item"])
	var itFail models.WorkItem
	_ = json.Unmarshal(rawFailItem, &itFail)
	if itFail.Status != "BLOCKED" || itFail.BlockedReason != "Falha de migração SQL no staging" {
		t.Fatalf("expected BLOCKED with blocked_reason, got status=%s reason=%q", itFail.Status, itFail.BlockedReason)
	}
}

func TestF6_OriginGuardJWKSAndFinOps(t *testing.T) {
	// 1. Generate real RSA 2048 keypair and serve Google JWKS JSON locally
	privKey, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatalf("generate rsa key: %v", err)
	}
	const kid = "test-google-kid-1"
	const expectedAud = "sandbox-harn-client.apps.googleusercontent.com"

	jwksHits := 0
	tokenInfoHits := 0

	jwksSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		jwksHits++
		eBytes := big.NewInt(int64(privKey.PublicKey.E)).Bytes()
		doc := map[string]any{
			"keys": []map[string]any{
				{
					"kty": "RSA",
					"kid": kid,
					"alg": "RS256",
					"use": "sig",
					"n":   base64.RawURLEncoding.EncodeToString(privKey.PublicKey.N.Bytes()),
					"e":   base64.RawURLEncoding.EncodeToString(eBytes),
				},
			},
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(doc)
	}))
	defer jwksSrv.Close()

	tokenInfoSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		tokenInfoHits++
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer tokenInfoSrv.Close()

	env := newHarnTestEnv(t, "", jwksSrv.URL, tokenInfoSrv.URL, expectedAud, "")
	now := env.getNow()

	// 2. Valid RS256 Google ID Token verified locally via JWKS (0 hits to tokeninfo!)
	validJWT := signTestRS256JWT(t, privKey, kid, map[string]any{
		"iss":            "https://accounts.google.com",
		"aud":            expectedAud,
		"sub":            "10987654321",
		"email":          "vinicius.pinheiro@grupopermaneo.com.br",
		"email_verified": true,
		"name":           "Vinicius Pinheiro",
		"iat":            now.Add(-1 * time.Minute).Unix(),
		"exp":            now.Add(1 * time.Hour).Unix(),
	})
	resp, authRes := env.doJSON(t, http.MethodPost, "/api/auth/google", "", map[string]any{
		"credential": validJWT,
	})
	if resp.StatusCode != http.StatusOK || authRes["ok"] != true {
		t.Fatalf("expected local JWKS RS256 verification to succeed, got %d %+v", resp.StatusCode, authRes)
	}
	if jwksHits != 1 || tokenInfoHits != 0 {
		t.Fatalf("expected 1 JWKS fetch and 0 tokeninfo calls, got jwks=%d tokeninfo=%d", jwksHits, tokenInfoHits)
	}

	// Second call uses cached JWKS (still jwksHits == 1!)
	resp, _ = env.doJSON(t, http.MethodPost, "/api/auth/google", "", map[string]any{
		"credential": validJWT,
	})
	if resp.StatusCode != http.StatusOK || jwksHits != 1 {
		t.Fatalf("expected JWKS cache hit without re-fetching, status=%d jwksHits=%d", resp.StatusCode, jwksHits)
	}

	// 3. Expired RS256 token -> 401
	expiredJWT := signTestRS256JWT(t, privKey, kid, map[string]any{
		"iss":            "https://accounts.google.com",
		"aud":            expectedAud,
		"email":          "vinicius.pinheiro@grupopermaneo.com.br",
		"email_verified": true,
		"exp":            now.Add(-5 * time.Minute).Unix(),
	})
	resp, _ = env.doJSON(t, http.MethodPost, "/api/auth/google", "", map[string]any{"credential": expiredJWT})
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 for expired JWT, got %d", resp.StatusCode)
	}

	// 4. Wrong audience -> 401
	wrongAudJWT := signTestRS256JWT(t, privKey, kid, map[string]any{
		"iss":            "https://accounts.google.com",
		"aud":            "other-client-id.apps.googleusercontent.com",
		"email":          "vinicius.pinheiro@grupopermaneo.com.br",
		"email_verified": true,
		"exp":            now.Add(1 * time.Hour).Unix(),
	})
	resp, _ = env.doJSON(t, http.MethodPost, "/api/auth/google", "", map[string]any{"credential": wrongAudJWT})
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 for wrong aud JWT, got %d", resp.StatusCode)
	}

	// 5. Tampered signature -> 401
	tampered := validJWT[:len(validJWT)-4] + "AAAA"
	resp, _ = env.doJSON(t, http.MethodPost, "/api/auth/google", "", map[string]any{"credential": tampered})
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 for tampered RS256 signature, got %d", resp.StatusCode)
	}

	// 6. Origin Guard Anti-CSRF: forbidden Origin on POST -> 403 ORIGIN_FORBIDDEN
	resp, csrfRes := doReqWithHeaders(t, env.server.URL+"/api/spaces/PDTI/items", http.MethodPost, map[string]string{
		"X-User-Id": "usr_vp",
		"Origin":    "https://evil.attacker.example",
	}, map[string]any{"title": "CSRF Card"})
	if resp.StatusCode != http.StatusForbidden || csrfRes["code"] != "ORIGIN_FORBIDDEN" {
		t.Fatalf("expected 403 ORIGIN_FORBIDDEN for disallowed Origin, got %d %+v", resp.StatusCode, csrfRes)
	}

	// Allowed sandbox Origin (:5174) -> 201 Created
	resp, okOriginRes := doReqWithHeaders(t, env.server.URL+"/api/spaces/PDTI/items", http.MethodPost, map[string]string{
		"X-User-Id": "usr_vp",
		"Origin":    "http://localhost:5174",
	}, map[string]any{"title": "Valid Origin Card"})
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("expected 201 for allowed Origin http://localhost:5174, got %d %+v", resp.StatusCode, okOriginRes)
	}

	// 7. FinOps Status & Config
	resp, finRes := env.doJSON(t, http.MethodGet, "/api/finops/status", "usr_vp", nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET /api/finops/status failed: %d %+v", resp.StatusCode, finRes)
	}
	if finRes["oidc_jwks_enabled"] != true || finRes["origin_guard_enabled"] != true || finRes["sandbox_mode"] != false {
		t.Fatalf("expected production hardening flags in finops status: %+v", finRes)
	}

	// Non-main-admin PATCH /api/finops/config -> 403
	resp, _ = env.doJSON(t, http.MethodPatch, "/api/finops/config", "usr_cb", map[string]any{
		"max_cost_usd_24h": 2.5,
	})
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for non-main-admin PATCH /api/finops/config, got %d", resp.StatusCode)
	}

	// Negative budget -> 422
	resp, _ = env.doJSON(t, http.MethodPatch, "/api/finops/config", "usr_vp", map[string]any{
		"max_cost_usd_24h": -1.0,
	})
	if resp.StatusCode != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422 for negative max_cost_usd_24h, got %d", resp.StatusCode)
	}

	// Main Admin updates budget -> 200 and persisted in status
	resp, patchFin := env.doJSON(t, http.MethodPatch, "/api/finops/config", "usr_vp", map[string]any{
		"max_cost_usd_24h": 2.5,
	})
	if resp.StatusCode != http.StatusOK || patchFin["max_cost_usd_24h"] != 2.5 {
		t.Fatalf("expected 200 with max_cost_usd_24h=2.5, got %d %+v", resp.StatusCode, patchFin)
	}

	// Verify DefaultConfigFromEnv includes production defaults (:8090 & :5173/:8080)
	defCfg := handlers.DefaultConfigFromEnv()
	if !strings.Contains(defCfg.IAServiceURL, ":8090") {
		t.Fatalf("expected default IA_SERVICE_URL on :8090, got %s", defCfg.IAServiceURL)
	}
	has5173 := false
	has8080 := false
	for _, o := range defCfg.CORSOrigins {
		if o == "http://localhost:5173" {
			has5173 = true
		}
		if o == "http://localhost:8080" {
			has8080 = true
		}
	}
	if !has5173 || !has8080 {
		t.Fatalf("expected :5173 and :8080 in DefaultConfigFromEnv().CORSOrigins, got %+v", defCfg.CORSOrigins)
	}
}
