package handlers_test

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
)

func TestQAHardeningValidationsAndPermanentDelete(t *testing.T) {
	env := newTestEnvWithTokenInfo(t, "", "", "")
	defer env.server.Close()
	defer env.store.Close()
	ts := env.server

	do := func(method, path string, body any) (int, string) {
		var r io.Reader
		if body != nil {
			b, _ := json.Marshal(body)
			r = bytes.NewReader(b)
		}
		req, _ := http.NewRequest(method, ts.URL+path, r)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-User-Id", "usr_vp")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		raw, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, string(raw)
	}

	// 1. Title > 255 chars rejected with 422
	longTitle := strings.Repeat("A", 256)
	st, out := do(http.MethodPost, "/api/spaces/PDTI/items", map[string]any{
		"title":     longTitle,
		"item_type": "Task",
	})
	if st != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422 for title > 255, got %d: %s", st, out)
	}

	// Create a valid item for PATCH tests
	st, out = do(http.MethodPost, "/api/spaces/PDTI/items", map[string]any{
		"title":      "Valid QA Task",
		"item_type":  "Task",
		"start_date": "2026-12-10",
		"due_date":   "2026-12-20",
	})
	if st != http.StatusCreated {
		t.Fatalf("expected 201 for valid item, got %d: %s", st, out)
	}
	var created struct {
		Item struct {
			ID string `json:"id"`
		} `json:"item"`
	}
	_ = json.Unmarshal([]byte(out), &created)
	id := created.Item.ID

	// 2. PATCH negative and absurd direct_hours -> 422
	for _, h := range []float64{-50, 99999} {
		st, out = do(http.MethodPatch, "/api/items/"+id, map[string]any{"direct_hours": h})
		if st != http.StatusUnprocessableEntity {
			t.Fatalf("expected 422 for direct_hours=%v, got %d: %s", h, st, out)
		}
	}

	// 3. Impossible date '2026-13-45' -> 422
	st, out = do(http.MethodPatch, "/api/items/"+id, map[string]any{"due_date": "2026-13-45"})
	if st != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422 for invalid calendar date, got %d: %s", st, out)
	}

	// 4. due_date < start_date -> 422
	st, out = do(http.MethodPatch, "/api/items/"+id, map[string]any{"due_date": "2026-01-01"})
	if st != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422 for due < start, got %d: %s", st, out)
	}

	// 5. M3: Non-existent assignee_id -> 422 without leaking SQLSTATE/table/constraint
	st, out = do(http.MethodPatch, "/api/items/"+id, map[string]any{"assignee_id": "usr_naoexiste_999"})
	if st != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422 for invalid assignee_id, got %d: %s", st, out)
	}
	if strings.Contains(out, "SQLSTATE") || strings.Contains(out, "work_items_assignee_id_fkey") {
		t.Fatalf("leaked internal DB error: %s", out)
	}

	// 6. Permanent hard delete -> 200 and subsequent GET -> 404
	st, out = do(http.MethodDelete, "/api/items/"+id+"?permanent=true", nil)
	if st != http.StatusOK || !strings.Contains(out, `"permanent":true`) {
		t.Fatalf("expected 200 permanent delete, got %d: %s", st, out)
	}
	st, _ = do(http.MethodGet, "/api/items/"+id, nil)
	if st != http.StatusNotFound {
		t.Fatalf("expected 404 after permanent delete, got %d", st)
	}
}
