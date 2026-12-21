package db

import (
	"context"
	"fmt"
	"math"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	MaxWorkItemTitleRunes = 255
	MaxDirectHours        = 240.0
	MaxEstimatedHours     = 2000.0
	MaxSLATargetHours     = 2000.0
	MaxWorklogHours       = 24.0
)

func validateWorkItemTitle(title string) error {
	t := strings.TrimSpace(title)
	if t == "" {
		return fmt.Errorf("%w: título do item é obrigatório", ErrInvalidInput)
	}
	if utf8.RuneCountInString(t) > MaxWorkItemTitleRunes {
		return fmt.Errorf("%w: título excede o limite máximo de %d caracteres", ErrInvalidInput, MaxWorkItemTitleRunes)
	}
	return nil
}

func validateHoursBounds(field string, val float64, maxVal float64) error {
	if math.IsNaN(val) || math.IsInf(val, 0) {
		return fmt.Errorf("%w: valor inválido para %s", ErrInvalidInput, field)
	}
	if val < 0 {
		return fmt.Errorf("%w: %s não pode ser negativo", ErrInvalidInput, field)
	}
	if val > maxVal {
		return fmt.Errorf("%w: %s excede o limite máximo permitido (%.0fh)", ErrInvalidInput, field, maxVal)
	}
	return nil
}

func validateISODate(field, raw string) error {
	d := strings.TrimSpace(raw)
	if d == "" {
		return nil
	}
	parsed, err := time.Parse("2006-01-02", d)
	if err != nil || parsed.Format("2006-01-02") != d {
		return fmt.Errorf("%w: data inválida em %s (use o formato YYYY-MM-DD válido)", ErrInvalidInput, field)
	}
	return nil
}

func validateDateRange(startDate, dueDate string) error {
	s := strings.TrimSpace(startDate)
	d := strings.TrimSpace(dueDate)
	if err := validateISODate("start_date", s); err != nil {
		return err
	}
	if err := validateISODate("due_date", d); err != nil {
		return err
	}
	if s != "" && d != "" && d < s {
		return fmt.Errorf("%w: data de vencimento não pode ser anterior à data de início", ErrInvalidInput)
	}
	return nil
}

func (s *Store) ensureAssigneeExists(ctx context.Context, assigneeID string) error {
	id := strings.TrimSpace(assigneeID)
	if id == "" {
		return nil
	}
	var exists string
	err := s.db.QueryRowContext(ctx, s.rebind(`SELECT id FROM users WHERE id = ?`), id).Scan(&exists)
	if err != nil {
		return fmt.Errorf("%w: responsável informado não foi encontrado", ErrInvalidInput)
	}
	return nil
}

func (s *Store) DeleteWorkItemPermanently(ctx context.Context, itemIDOrCode string) (string, error) {
	realID, spaceKey, err := s.resolveSpaceForItem(ctx, itemIDOrCode)
	if err != nil {
		return "", err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return "", err
	}
	defer func() { _ = tx.Rollback() }()

	// Delete grandchildren, children, then the item itself (safe across SQLite & Postgres)
	subQ := s.rebind(`SELECT id FROM work_items WHERE id = ? OR parent_id = ? OR parent_id IN (SELECT id FROM work_items WHERE parent_id = ?)`)
	rows, err := tx.QueryContext(ctx, subQ, realID, realID, realID)
	if err != nil {
		return "", err
	}
	ids := []string{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err == nil && id != "" {
			ids = append(ids, id)
		}
	}
	_ = rows.Close()

	for _, id := range ids {
		_, _ = tx.ExecContext(ctx, s.rebind(`DELETE FROM work_item_attachments WHERE item_id = ?`), id)
		_, _ = tx.ExecContext(ctx, s.rebind(`DELETE FROM permatrack_worklogs WHERE item_id = ?`), id)
		_, _ = tx.ExecContext(ctx, s.rebind(`DELETE FROM item_comments WHERE item_id = ?`), id)
		_, _ = tx.ExecContext(ctx, s.rebind(`DELETE FROM issue_activity_ledger WHERE item_id = ?`), id)
	}
	if _, err := tx.ExecContext(ctx, s.rebind(`
		DELETE FROM work_items
		WHERE id = ? OR parent_id = ? OR parent_id IN (SELECT id FROM work_items WHERE parent_id = ?)
	`), realID, realID, realID); err != nil {
		return "", err
	}
	if err := tx.Commit(); err != nil {
		return "", err
	}
	return spaceKey, nil
}
