package db

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"time"

	"github.com/permaneo/permaplan-api/internal/models"
)

const MaxAttachmentBytes = 10 << 20 // 10 MiB

func (s *Store) GetSpaceWorkflowConfig(ctx context.Context, spaceKey string) (models.SpaceWorkflowConfig, error) {
	upperKey := strings.ToUpper(strings.TrimSpace(spaceKey))
	cfg := models.SpaceWorkflowConfig{
		SpaceKey:                upperKey,
		RequireAssigneeOnActive: false,
		RequireNoteOnBlocked:    true,
		EnforceWIPLimit:         false,
	}
	q := s.rebind(`SELECT require_assignee_on_active, require_note_on_blocked, enforce_wip_limit, updated_at FROM space_workflow_rules WHERE space_key = ?`)
	var updatedRaw any
	err := s.db.QueryRowContext(ctx, q, upperKey).Scan(
		&cfg.RequireAssigneeOnActive,
		&cfg.RequireNoteOnBlocked,
		&cfg.EnforceWIPLimit,
		&updatedRaw,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return cfg, nil
	}
	if err != nil {
		return cfg, err
	}
	cfg.UpdatedAt = scanTimeStr(updatedRaw)
	return cfg, nil
}

func (s *Store) UpdateSpaceWorkflowConfig(ctx context.Context, spaceKey string, cfg models.SpaceWorkflowConfig) (models.SpaceWorkflowConfig, error) {
	sp, err := s.GetSpace(ctx, spaceKey)
	if err != nil {
		return models.SpaceWorkflowConfig{}, err
	}
	nowStr := formatTimeUTC(time.Now())
	q := s.rebind(`
		INSERT INTO space_workflow_rules (space_key, require_assignee_on_active, require_note_on_blocked, enforce_wip_limit, updated_at)
		VALUES (?, ?, ?, ?, ?)
		ON CONFLICT (space_key) DO UPDATE SET
			require_assignee_on_active = EXCLUDED.require_assignee_on_active,
			require_note_on_blocked = EXCLUDED.require_note_on_blocked,
			enforce_wip_limit = EXCLUDED.enforce_wip_limit,
			updated_at = EXCLUDED.updated_at
	`)
	if _, err := s.db.ExecContext(ctx, q, sp.Key, cfg.RequireAssigneeOnActive, cfg.RequireNoteOnBlocked, cfg.EnforceWIPLimit, nowStr); err != nil {
		return models.SpaceWorkflowConfig{}, err
	}
	// Sync requires_note on BLOCKED status so enforcement stays unified
	if blockedQ := s.rebind(`UPDATE space_statuses SET requires_note = ? WHERE space_key = ? AND key = 'BLOCKED'`); blockedQ != "" {
		_, _ = s.db.ExecContext(ctx, blockedQ, cfg.RequireNoteOnBlocked, sp.Key)
	}
	return s.GetSpaceWorkflowConfig(ctx, sp.Key)
}

func sanitizeAttachmentName(name string) string {
	base := filepath.Base(strings.TrimSpace(name))
	base = strings.ReplaceAll(base, `"`, "_")
	base = strings.ReplaceAll(base, "\r", "")
	base = strings.ReplaceAll(base, "\n", "")
	if base == "" || base == "." || base == ".." {
		return "anexo.bin"
	}
	if len(base) > 180 {
		base = base[:180]
	}
	return base
}

func (s *Store) ListAttachments(ctx context.Context, itemID string) ([]models.WorkItemAttachment, error) {
	q := s.rebind(`
		SELECT id, item_id, space_key, filename, content_type, size_bytes, uploaded_by_id, uploaded_by_name, created_at
		FROM work_item_attachments
		WHERE item_id = ?
		ORDER BY created_at DESC
	`)
	rows, err := s.db.QueryContext(ctx, q, itemID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []models.WorkItemAttachment{}
	for rows.Next() {
		var a models.WorkItemAttachment
		var createdRaw any
		if err := rows.Scan(
			&a.ID, &a.ItemID, &a.SpaceKey, &a.Filename, &a.ContentType,
			&a.SizeBytes, &a.UploadedByID, &a.UploadedByName, &createdRaw,
		); err != nil {
			return nil, err
		}
		a.CreatedAt = scanTimeStr(createdRaw)
		out = append(out, a)
	}
	return out, rows.Err()
}

func (s *Store) CreateAttachment(
	ctx context.Context,
	actor *models.User,
	itemID string,
	filename string,
	contentType string,
	data []byte,
) (*models.WorkItemAttachment, error) {
	realID, spaceKey, err := s.resolveSpaceForItem(ctx, itemID)
	if err != nil {
		return nil, err
	}
	if len(data) == 0 {
		return nil, fmt.Errorf("%w: arquivo vazio", ErrInvalidInput)
	}
	if len(data) > MaxAttachmentBytes {
		return nil, fmt.Errorf("%w: arquivo excede o limite de 10 MB", ErrInvalidInput)
	}
	cleanName := sanitizeAttachmentName(filename)
	ct := strings.TrimSpace(contentType)
	if ct == "" {
		ct = "application/octet-stream"
	}
	nowStr := formatTimeUTC(time.Now())
	attID := shortID("att")
	actorID, actorName := "", ""
	if actor != nil {
		actorID = actor.ID
		actorName = actor.Name
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	insQ := s.rebind(`
		INSERT INTO work_item_attachments (id, item_id, space_key, filename, content_type, size_bytes, data, uploaded_by_id, uploaded_by_name, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`)
	if _, err := tx.ExecContext(ctx, insQ, attID, realID, spaceKey, cleanName, ct, int64(len(data)), data, actorID, actorName, nowStr); err != nil {
		return nil, err
	}

	ledQ := s.rebind(`
		INSERT INTO issue_activity_ledger (id, space_key, item_id, actor_id, event_type, field_name, from_value, to_value, note, payload, created_at)
		VALUES (?, ?, ?, ?, 'attachment_added', 'attachment', '', ?, ?, '{}', ?)
	`)
	_, _ = tx.ExecContext(ctx, ledQ, shortID("led"), spaceKey, realID, actorID, cleanName, fmt.Sprintf("Anexo '%s' (%d bytes) adicionado", cleanName, len(data)), nowStr)

	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return &models.WorkItemAttachment{
		ID:             attID,
		ItemID:         realID,
		SpaceKey:       spaceKey,
		Filename:       cleanName,
		ContentType:    ct,
		SizeBytes:      int64(len(data)),
		UploadedByID:   actorID,
		UploadedByName: actorName,
		CreatedAt:      nowStr,
	}, nil
}

func (s *Store) GetAttachmentData(ctx context.Context, attachmentID string) (*models.WorkItemAttachment, []byte, error) {
	q := s.rebind(`
		SELECT id, item_id, space_key, filename, content_type, size_bytes, data, uploaded_by_id, uploaded_by_name, created_at
		FROM work_item_attachments
		WHERE id = ?
	`)
	var a models.WorkItemAttachment
	var data []byte
	var createdRaw any
	err := s.db.QueryRowContext(ctx, q, attachmentID).Scan(
		&a.ID, &a.ItemID, &a.SpaceKey, &a.Filename, &a.ContentType,
		&a.SizeBytes, &data, &a.UploadedByID, &a.UploadedByName, &createdRaw,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil, ErrNotFound
	}
	if err != nil {
		return nil, nil, err
	}
	a.CreatedAt = scanTimeStr(createdRaw)
	return &a, data, nil
}

func (s *Store) DeleteAttachment(ctx context.Context, actor *models.User, attachmentID string) (*models.WorkItemAttachment, error) {
	att, _, err := s.GetAttachmentData(ctx, attachmentID)
	if err != nil {
		return nil, err
	}
	nowStr := formatTimeUTC(time.Now())
	actorID := ""
	if actor != nil {
		actorID = actor.ID
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.ExecContext(ctx, s.rebind(`DELETE FROM work_item_attachments WHERE id = ?`), attachmentID); err != nil {
		return nil, err
	}
	ledQ := s.rebind(`
		INSERT INTO issue_activity_ledger (id, space_key, item_id, actor_id, event_type, field_name, from_value, to_value, note, payload, created_at)
		VALUES (?, ?, ?, ?, 'attachment_deleted', 'attachment', ?, '', ?, '{}', ?)
	`)
	_, _ = tx.ExecContext(ctx, ledQ, shortID("led"), att.SpaceKey, att.ItemID, actorID, att.Filename, fmt.Sprintf("Anexo '%s' removido", att.Filename), nowStr)

	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return att, nil
}
