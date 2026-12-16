package handlers

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"

	"github.com/permaneo/permaplan-api/internal/db"
	"github.com/permaneo/permaplan-api/internal/models"
	"github.com/permaneo/permaplan-api/internal/sse"
)

func (a *API) handleUpdateSpaceWorkflow(w http.ResponseWriter, r *http.Request) {
	spaceKey := r.PathValue("spaceKey")
	var req struct {
		RequireAssigneeOnActive bool `json:"require_assignee_on_active"`
		RequireNoteOnBlocked    bool `json:"require_note_on_blocked"`
		EnforceWIPLimit         bool `json:"enforce_wip_limit"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "JSON inválido"})
		return
	}
	cfg, err := a.store.UpdateSpaceWorkflowConfig(r.Context(), spaceKey, models.SpaceWorkflowConfig{
		RequireAssigneeOnActive: req.RequireAssigneeOnActive,
		RequireNoteOnBlocked:    req.RequireNoteOnBlocked,
		EnforceWIPLimit:         req.EnforceWIPLimit,
	})
	if err != nil {
		mapStoreError(w, err)
		return
	}
	a.hub.Broadcast(sse.Event{Type: "schema_updated", SpaceKey: cfg.SpaceKey})
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "workflow": cfg})
}

func (a *API) handleListAttachments(w http.ResponseWriter, r *http.Request) {
	itemID := r.PathValue("itemId")
	realID, _, _, ok := a.checkItemSpaceAccess(w, r, itemID, "user")
	if !ok {
		return
	}
	items, err := a.store.ListAttachments(r.Context(), realID)
	if err != nil {
		mapStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "attachments": items})
}

func (a *API) handleUploadAttachment(w http.ResponseWriter, r *http.Request) {
	itemID := r.PathValue("itemId")
	realID, spaceKey, _, ok := a.checkItemSpaceAccess(w, r, itemID, "user")
	if !ok {
		return
	}
	actor := currentUser(r)

	if err := r.ParseMultipartForm(db.MaxAttachmentBytes + (1 << 20)); err != nil {
		writeJSON(w, http.StatusRequestEntityTooLarge, map[string]any{
			"ok":    false,
			"error": "Arquivo excede o limite máximo de 10 MB ou formulário inválido",
		})
		return
	}
	file, header, err := r.FormFile("file")
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": "Campo 'file' obrigatório no upload multipart",
		})
		return
	}
	defer file.Close()

	limited := io.LimitReader(file, db.MaxAttachmentBytes+1)
	data, err := io.ReadAll(limited)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Falha ao ler arquivo enviado"})
		return
	}
	if int64(len(data)) > db.MaxAttachmentBytes {
		writeJSON(w, http.StatusRequestEntityTooLarge, map[string]any{
			"ok":    false,
			"error": "Arquivo excede o limite de 10 MB",
		})
		return
	}

	ct := strings.TrimSpace(header.Header.Get("Content-Type"))
	if ct == "" {
		ct = http.DetectContentType(data)
	}
	att, err := a.store.CreateAttachment(r.Context(), actor, realID, header.Filename, ct, data)
	if err != nil {
		mapStoreError(w, err)
		return
	}
	a.hub.Broadcast(sse.Event{Type: "item_updated", SpaceKey: spaceKey, ItemID: realID})
	writeJSON(w, http.StatusCreated, map[string]any{"ok": true, "attachment": att})
}

func (a *API) handleDownloadAttachment(w http.ResponseWriter, r *http.Request) {
	attID := r.PathValue("attachmentId")
	att, data, err := a.store.GetAttachmentData(r.Context(), attID)
	if err != nil {
		mapStoreError(w, err)
		return
	}
	if _, _, _, ok := a.checkItemSpaceAccess(w, r, att.ItemID, "user"); !ok {
		return
	}

	ct := att.ContentType
	if ct == "" {
		ct = "application/octet-stream"
	}
	w.Header().Set("Content-Type", ct)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`, att.Filename))
	w.Header().Set("Content-Length", fmt.Sprintf("%d", len(data)))
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(data)
}

func (a *API) handleDeleteAttachment(w http.ResponseWriter, r *http.Request) {
	attID := r.PathValue("attachmentId")
	att, _, err := a.store.GetAttachmentData(r.Context(), attID)
	if err != nil {
		mapStoreError(w, err)
		return
	}
	realID, spaceKey, _, ok := a.checkItemSpaceAccess(w, r, att.ItemID, "user")
	if !ok {
		return
	}
	actor := currentUser(r)
	deleted, err := a.store.DeleteAttachment(r.Context(), actor, attID)
	if err != nil {
		mapStoreError(w, err)
		return
	}
	a.hub.Broadcast(sse.Event{Type: "item_updated", SpaceKey: spaceKey, ItemID: realID})
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "deleted_id": deleted.ID})
}
