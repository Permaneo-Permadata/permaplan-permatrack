package handlers_test

import (
	"bytes"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"testing"
)

func TestV42AttachmentsWorkflowAndSpaceExtraMembers(t *testing.T) {
	env := newTestEnvWithTokenInfo(t, "", "", "")
	defer env.server.Close()
	defer env.store.Close()
	ts := env.server

	// 0. Create a fresh item in PDTI for attachment testing
	seedBody, _ := json.Marshal(map[string]any{
		"title":     "Item de teste v4.2 anexos",
		"item_type": "Task",
	})
	reqSeed, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/spaces/PDTI/items", bytes.NewReader(seedBody))
	reqSeed.Header.Set("Content-Type", "application/json")
	reqSeed.Header.Set("X-User-Id", "usr_vp")
	respSeed, err := http.DefaultClient.Do(reqSeed)
	if err != nil {
		t.Fatal(err)
	}
	var seedOut struct {
		Item struct {
			ID   string `json:"id"`
			Code string `json:"code"`
		} `json:"item"`
	}
	_ = json.NewDecoder(respSeed.Body).Decode(&seedOut)
	respSeed.Body.Close()
	if respSeed.StatusCode != http.StatusCreated || seedOut.Item.ID == "" {
		t.Fatalf("failed to create seed item: %d", respSeed.StatusCode)
	}

	// 1. Upload attachment to created item as Vinicius (Main Admin)
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	fw, err := mw.CreateFormFile("file", "especificacao-v42.txt")
	if err != nil {
		t.Fatal(err)
	}
	payload := []byte("Especificacao tecnica PermaPlan v4.2 - anexo real")
	_, _ = fw.Write(payload)
	_ = mw.Close()

	req, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/items/"+seedOut.Item.ID+"/attachments", &body)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.Header.Set("X-User-Id", "usr_vp")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusCreated {
		raw, _ := io.ReadAll(resp.Body)
		t.Fatalf("expected 201 on attachment upload, got %d: %s", resp.StatusCode, string(raw))
	}
	var upOut struct {
		OK         bool `json:"ok"`
		Attachment struct {
			ID       string `json:"id"`
			Filename string `json:"filename"`
			Size     int64  `json:"size_bytes"`
		} `json:"attachment"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&upOut)
	if !upOut.OK || upOut.Attachment.ID == "" || upOut.Attachment.Filename != "especificacao-v42.txt" {
		t.Fatalf("unexpected upload response: %+v", upOut)
	}

	// 2. List attachments
	reqList, _ := http.NewRequest(http.MethodGet, ts.URL+"/api/items/"+seedOut.Item.ID+"/attachments", nil)
	reqList.Header.Set("X-User-Id", "usr_vp")
	respList, err := http.DefaultClient.Do(reqList)
	if err != nil {
		t.Fatal(err)
	}
	defer respList.Body.Close()
	if respList.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 on list attachments, got %d", respList.StatusCode)
	}

	// 3. Download attachment bytes & verify X-Content-Type-Options: nosniff
	reqDl, _ := http.NewRequest(http.MethodGet, ts.URL+"/api/attachments/"+upOut.Attachment.ID, nil)
	reqDl.Header.Set("X-User-Id", "usr_vp")
	respDl, err := http.DefaultClient.Do(reqDl)
	if err != nil {
		t.Fatal(err)
	}
	defer respDl.Body.Close()
	dlBytes, _ := io.ReadAll(respDl.Body)
	if respDl.StatusCode != http.StatusOK || !bytes.Equal(dlBytes, payload) {
		t.Fatalf("download mismatch: status=%d len=%d", respDl.StatusCode, len(dlBytes))
	}
	if respDl.Header.Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("expected nosniff header")
	}

	// 4. Delete attachment
	reqDel, _ := http.NewRequest(http.MethodDelete, ts.URL+"/api/attachments/"+upOut.Attachment.ID, nil)
	reqDel.Header.Set("X-User-Id", "usr_vp")
	respDel, err := http.DefaultClient.Do(reqDel)
	if err != nil {
		t.Fatal(err)
	}
	respDel.Body.Close()
	if respDel.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 on attachment delete, got %d", respDel.StatusCode)
	}

	// 5. Create Space with creator as automatic owner + optional extra_members
	spBody, _ := json.Marshal(map[string]any{
		"key":         "MKT",
		"name":        "Marketing Growth",
		"description": "Campanhas",
		"extra_members": []map[string]string{
			{"email": "larissa.andrade@grupopermaneo.com.br", "name": "Larissa", "space_role": "editor"},
		},
	})
	reqSp, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/spaces", bytes.NewReader(spBody))
	reqSp.Header.Set("Content-Type", "application/json")
	reqSp.Header.Set("X-User-Id", "usr_vp")
	respSp, err := http.DefaultClient.Do(reqSp)
	if err != nil {
		t.Fatal(err)
	}
	respSp.Body.Close()
	if respSp.StatusCode != http.StatusCreated {
		t.Fatalf("expected 201 creating space with extra_members, got %d", respSp.StatusCode)
	}

	// 6. Workflow config: require_assignee_on_active blocks moving unassigned item to DESENVOLVIMENTO
	wfBody, _ := json.Marshal(map[string]any{
		"require_assignee_on_active": true,
		"require_note_on_blocked":    true,
		"enforce_wip_limit":          false,
	})
	reqWf, _ := http.NewRequest(http.MethodPut, ts.URL+"/api/spaces/MKT/workflow", bytes.NewReader(wfBody))
	reqWf.Header.Set("Content-Type", "application/json")
	reqWf.Header.Set("X-User-Id", "usr_vp")
	respWf, err := http.DefaultClient.Do(reqWf)
	if err != nil {
		t.Fatal(err)
	}
	respWf.Body.Close()
	if respWf.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 updating workflow, got %d", respWf.StatusCode)
	}

	// Create unassigned item in MKT
	itemBody, _ := json.Marshal(map[string]any{
		"title":     "Criar landing page",
		"item_type": "Task",
	})
	reqIt, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/spaces/MKT/items", bytes.NewReader(itemBody))
	reqIt.Header.Set("Content-Type", "application/json")
	reqIt.Header.Set("X-User-Id", "usr_vp")
	respIt, err := http.DefaultClient.Do(reqIt)
	if err != nil {
		t.Fatal(err)
	}
	var itOut struct {
		Item struct {
			ID string `json:"id"`
		} `json:"item"`
	}
	_ = json.NewDecoder(respIt.Body).Decode(&itOut)
	respIt.Body.Close()

	// Try moving unassigned item to DESENVOLVIMENTO -> should fail 422
	patchBody, _ := json.Marshal(map[string]any{"status": "DESENVOLVIMENTO"})
	reqPatch, _ := http.NewRequest(http.MethodPatch, ts.URL+"/api/items/"+itOut.Item.ID, bytes.NewReader(patchBody))
	reqPatch.Header.Set("Content-Type", "application/json")
	reqPatch.Header.Set("X-User-Id", "usr_vp")
	respPatch, err := http.DefaultClient.Do(reqPatch)
	if err != nil {
		t.Fatal(err)
	}
	respPatch.Body.Close()
	if respPatch.StatusCode != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422 when workflow requires assignee, got %d", respPatch.StatusCode)
	}
}
