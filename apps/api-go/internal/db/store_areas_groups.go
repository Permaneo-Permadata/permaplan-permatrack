package db

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/permaneo/permaplan-api/internal/models"
)

type defaultAreaSeed struct {
	id, name, desc, color string
}

var canonicalOrgAreas = []defaultAreaSeed{
	{"area_dados_ia", "Dados & IA", "Engenharia de Dados, Analytics, MLOps e Agentes IAOps", "#6467C1"},
	{"area_gov_dados", "Governança Dados", "Arquitetura, Segurança da Informação, LGPD e Linhagem", "#4338CA"},
	{"area_ti_sistemas", "Sistemas", "Sustentação Cloud, Infraestrutura, TI Corporativa e Integrações", "#2563EB"},
	{"area_comercial", "Comercial", "Vendas Consultivas, Inside Sales, Closer e Expansão", "#0EA5E9"},
	{"area_marketing", "Marketing", "Performance, Conteúdo, Lançamentos, Tráfego e Branding", "#D97706"},
	{"area_financeiro", "Financeiro", "FP&A, Tesouraria, Contas a Pagar/Receber e Controladoria", "#16A34A"},
	{"area_juridico", "Jurídico", "Contratos, Societário, Compliance e Propriedade Intelectual", "#7C3AED"},
	{"area_compras", "Compras", "Suprimentos, Facilities, Viagens Corporativas e Fornecedores", "#0D9488"},
	{"area_gpp", "GPP", "Gestão de Portfólio, Projetos Estratégicos e PMO", "#EA580C"},
	{"area_crm", "CRM", "Relacionamento, Automação de Jornadas, Retenção e Lifecycle", "#DB2777"},
	{"area_pessoas", "Pessoas & Cultura", "RH, Recrutamento, Onboarding, Desenvolvimento e DP", "#0891B2"},
	{"area_produto", "Produto & Operações", "Gestão de Produtos Digitais, Sucesso do Aluno/Cliente (CX) e Operações", "#4F46E5"},
	{"area_diretoria", "Diretoria", "Conselho Executivo, Sócios e Liderança Institucional", "#051235"},
	{"area_corporativo", "Corporativo", "Quadro Geral Corporativo (aguardando alocação setorial específica)", "#64748B"},
}

func (s *Store) ensureAreasAndGroups(ctx context.Context, nowStr string) error {
	ddl := []string{
		`CREATE TABLE IF NOT EXISTS org_areas (
			id TEXT PRIMARY KEY,
			name TEXT NOT NULL UNIQUE,
			description TEXT NOT NULL DEFAULT '',
			color TEXT NOT NULL DEFAULT '#6467C1',
			created_at TEXT NOT NULL,
			updated_at TEXT NOT NULL
		)`,
		`CREATE TABLE IF NOT EXISTS org_groups (
			id TEXT PRIMARY KEY,
			name TEXT NOT NULL UNIQUE,
			slug TEXT NOT NULL UNIQUE,
			description TEXT NOT NULL DEFAULT '',
			color TEXT NOT NULL DEFAULT '#6467C1',
			created_by TEXT NOT NULL DEFAULT '',
			created_at TEXT NOT NULL,
			updated_at TEXT NOT NULL
		)`,
		`CREATE TABLE IF NOT EXISTS org_group_members (
			group_id TEXT NOT NULL REFERENCES org_groups(id) ON DELETE CASCADE,
			user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			added_by TEXT NOT NULL DEFAULT '',
			added_at TEXT NOT NULL,
			PRIMARY KEY (group_id, user_id)
		)`,
		`CREATE INDEX IF NOT EXISTS org_group_members_user_id_idx ON org_group_members(user_id)`,
		`CREATE INDEX IF NOT EXISTS users_area_idx ON users(area)`,
	}
	for _, stmt := range ddl {
		if _, err := s.db.ExecContext(ctx, stmt); err != nil {
			return err
		}
	}

	insArea := s.rebind(`INSERT INTO org_areas (id, name, description, color, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`)
	for _, a := range canonicalOrgAreas {
		var cnt int
		_ = s.db.QueryRowContext(ctx, s.rebind(`SELECT COUNT(*) FROM org_areas WHERE LOWER(name) = LOWER(?) OR id = ?`), a.name, a.id).Scan(&cnt)
		if cnt == 0 {
			_, _ = s.db.ExecContext(ctx, insArea, a.id, a.name, a.desc, a.color, nowStr, nowStr)
		}
	}

	// Also register any distinct non-empty area already present in users
	rows, err := s.db.QueryContext(ctx, `SELECT DISTINCT area FROM users WHERE area IS NOT NULL AND area <> ''`)
	if err == nil {
		var extraAreas []string
		for rows.Next() {
			var areaName string
			if rows.Scan(&areaName) == nil {
				trimmed := strings.TrimSpace(areaName)
				if trimmed != "" {
					extraAreas = append(extraAreas, trimmed)
				}
			}
		}
		rows.Close()
		for _, areaName := range extraAreas {
			var cnt int
			_ = s.db.QueryRowContext(ctx, s.rebind(`SELECT COUNT(*) FROM org_areas WHERE LOWER(name) = LOWER(?)`), areaName).Scan(&cnt)
			if cnt == 0 {
				_, _ = s.db.ExecContext(ctx, insArea, shortID("area"), areaName, "Setor importado do diretório corporativo", "#6467C1", nowStr, nowStr)
			}
		}
	}

	return nil
}

func (s *Store) ListOrgAreas(ctx context.Context) ([]models.OrgArea, error) {
	// Ensure any newly set user.area is reflected in org_areas
	nowStr := formatTimeUTC(time.Now().UTC())
	_ = s.ensureAreasAndGroups(ctx, nowStr)

	q := `
		SELECT a.id, a.name, a.description, a.color, a.created_at, a.updated_at,
		       COALESCE(cnt.total, 0) AS member_count
		FROM org_areas a
		LEFT JOIN (
			SELECT LOWER(area) AS area_lower, COUNT(*) AS total
			FROM users
			GROUP BY LOWER(area)
		) cnt ON cnt.area_lower = LOWER(a.name)
		ORDER BY CASE WHEN LOWER(a.name) = 'corporativo' THEN 1 ELSE 0 END ASC, a.name ASC
	`
	rows, err := s.db.QueryContext(ctx, q)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]models.OrgArea, 0, 16)
	for rows.Next() {
		var a models.OrgArea
		var createdRaw, updatedRaw any
		if err := rows.Scan(&a.ID, &a.Name, &a.Description, &a.Color, &createdRaw, &updatedRaw, &a.MemberCount); err != nil {
			return nil, err
		}
		a.CreatedAt = scanTimeStr(createdRaw)
		a.UpdatedAt = scanTimeStr(updatedRaw)
		out = append(out, a)
	}
	return out, rows.Err()
}

func (s *Store) CreateOrgArea(ctx context.Context, actor *models.User, name, description, color string) (*models.OrgArea, error) {
	if actor == nil || !actor.IsMainAdmin {
		return nil, ErrForbidden
	}
	cleanName := strings.TrimSpace(name)
	if cleanName == "" {
		return nil, fmt.Errorf("%w: nome da Área é obrigatório", ErrInvalidInput)
	}
	cleanColor := strings.TrimSpace(color)
	if cleanColor == "" {
		cleanColor = "#6467C1"
	}
	var existing int
	_ = s.db.QueryRowContext(ctx, s.rebind(`SELECT COUNT(*) FROM org_areas WHERE LOWER(name) = LOWER(?)`), cleanName).Scan(&existing)
	if existing > 0 {
		return nil, fmt.Errorf("%w: já existe uma Área com o nome '%s'", ErrConflict, cleanName)
	}

	nowStr := formatTimeUTC(time.Now().UTC())
	id := shortID("area")
	ins := s.rebind(`INSERT INTO org_areas (id, name, description, color, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`)
	if _, err := s.db.ExecContext(ctx, ins, id, cleanName, strings.TrimSpace(description), cleanColor, nowStr, nowStr); err != nil {
		return nil, err
	}

	_, _ = s.db.ExecContext(ctx, s.rebind(`
		INSERT INTO rbac_audit_log (id, actor_id, actor_name, target_user_id, target_user_name, action, old_value, new_value, details, created_at)
		VALUES (?, ?, ?, ?, ?, 'area_created', '', ?, ?, ?)
	`), shortID("aud"), actor.ID, actor.Name, actor.ID, cleanName, cleanName, "Nova Área/Setor organizacional cadastrada: "+cleanName, nowStr)

	return &models.OrgArea{
		ID:          id,
		Name:        cleanName,
		Description: strings.TrimSpace(description),
		Color:       cleanColor,
		MemberCount: 0,
		CreatedAt:   nowStr,
		UpdatedAt:   nowStr,
	}, nil
}

func (s *Store) UpdateOrgArea(ctx context.Context, actor *models.User, areaID string, name, description, color *string) (*models.OrgArea, error) {
	if actor == nil || !actor.IsMainAdmin {
		return nil, ErrForbidden
	}

	var cur models.OrgArea
	var createdRaw, updatedRaw any
	err := s.db.QueryRowContext(ctx, s.rebind(`SELECT id, name, description, color, created_at, updated_at FROM org_areas WHERE id = ?`), strings.TrimSpace(areaID)).
		Scan(&cur.ID, &cur.Name, &cur.Description, &cur.Color, &createdRaw, &updatedRaw)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	cur.CreatedAt = scanTimeStr(createdRaw)

	nextName := cur.Name
	if name != nil && strings.TrimSpace(*name) != "" {
		nextName = strings.TrimSpace(*name)
	}
	nextDesc := cur.Description
	if description != nil {
		nextDesc = strings.TrimSpace(*description)
	}
	nextColor := cur.Color
	if color != nil && strings.TrimSpace(*color) != "" {
		nextColor = strings.TrimSpace(*color)
	}

	if !strings.EqualFold(nextName, cur.Name) {
		if strings.EqualFold(cur.Name, "Corporativo") {
			return nil, fmt.Errorf("%w: a área padrão 'Corporativo' não pode ser renomeada", ErrInvalidInput)
		}
		var dup int
		_ = s.db.QueryRowContext(ctx, s.rebind(`SELECT COUNT(*) FROM org_areas WHERE LOWER(name) = LOWER(?) AND id <> ?`), nextName, cur.ID).Scan(&dup)
		if dup > 0 {
			return nil, fmt.Errorf("%w: já existe outra Área com o nome '%s'", ErrConflict, nextName)
		}
	}

	nowStr := formatTimeUTC(time.Now().UTC())
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.ExecContext(ctx, s.rebind(`UPDATE org_areas SET name = ?, description = ?, color = ?, updated_at = ? WHERE id = ?`), nextName, nextDesc, nextColor, nowStr, cur.ID); err != nil {
		return nil, err
	}
	if cur.Name != nextName {
		if _, err := tx.ExecContext(ctx, s.rebind(`UPDATE users SET area = ?, updated_at = ? WHERE LOWER(area) = LOWER(?)`), nextName, nowStr, cur.Name); err != nil {
			return nil, err
		}
		_, _ = tx.ExecContext(ctx, s.rebind(`UPDATE work_items SET area = ?, updated_at = ? WHERE LOWER(area) = LOWER(?)`), nextName, nowStr, cur.Name)
	}

	var memberCount int
	_ = tx.QueryRowContext(ctx, s.rebind(`SELECT COUNT(*) FROM users WHERE LOWER(area) = LOWER(?)`), nextName).Scan(&memberCount)

	if err := tx.Commit(); err != nil {
		return nil, err
	}

	return &models.OrgArea{
		ID:          cur.ID,
		Name:        nextName,
		Description: nextDesc,
		Color:       nextColor,
		MemberCount: memberCount,
		CreatedAt:   cur.CreatedAt,
		UpdatedAt:   nowStr,
	}, nil
}

func (s *Store) DeleteOrgArea(ctx context.Context, actor *models.User, areaID string) (int, error) {
	if actor == nil || !actor.IsMainAdmin {
		return 0, ErrForbidden
	}
	var curName string
	err := s.db.QueryRowContext(ctx, s.rebind(`SELECT name FROM org_areas WHERE id = ?`), strings.TrimSpace(areaID)).Scan(&curName)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, ErrNotFound
	}
	if err != nil {
		return 0, err
	}
	if strings.EqualFold(curName, "Corporativo") {
		return 0, fmt.Errorf("%w: a Área padrão 'Corporativo' não pode ser excluída", ErrInvalidInput)
	}

	nowStr := formatTimeUTC(time.Now().UTC())
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer func() { _ = tx.Rollback() }()

	res, err := tx.ExecContext(ctx, s.rebind(`UPDATE users SET area = 'Corporativo', updated_at = ? WHERE LOWER(area) = LOWER(?)`), nowStr, curName)
	if err != nil {
		return 0, err
	}
	migrated, _ := res.RowsAffected()

	if _, err := tx.ExecContext(ctx, s.rebind(`DELETE FROM org_areas WHERE id = ?`), strings.TrimSpace(areaID)); err != nil {
		return 0, err
	}

	_, _ = tx.ExecContext(ctx, s.rebind(`
		INSERT INTO rbac_audit_log (id, actor_id, actor_name, target_user_id, target_user_name, action, old_value, new_value, details, created_at)
		VALUES (?, ?, ?, ?, ?, 'area_deleted', ?, 'Corporativo', ?, ?)
	`), shortID("aud"), actor.ID, actor.Name, actor.ID, curName, curName, fmt.Sprintf("Área '%s' removida (%d colaboradores movidos para Corporativo)", curName, migrated), nowStr)

	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return int(migrated), nil
}

func (s *Store) AssignUsersToArea(ctx context.Context, actor *models.User, areaID string, userIDs []string) (int, error) {
	if actor == nil || !actor.IsMainAdmin {
		return 0, ErrForbidden
	}
	var areaName string
	err := s.db.QueryRowContext(ctx, s.rebind(`SELECT name FROM org_areas WHERE id = ?`), strings.TrimSpace(areaID)).Scan(&areaName)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, ErrNotFound
	}
	if err != nil {
		return 0, err
	}

	nowStr := formatTimeUTC(time.Now().UTC())
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer func() { _ = tx.Rollback() }()

	upd := s.rebind(`UPDATE users SET area = ?, updated_at = ? WHERE id = ?`)
	updated := 0
	seen := make(map[string]bool, len(userIDs))
	for _, rawID := range userIDs {
		uid := strings.TrimSpace(rawID)
		if uid == "" || seen[uid] {
			continue
		}
		seen[uid] = true
		res, err := tx.ExecContext(ctx, upd, areaName, nowStr, uid)
		if err != nil {
			return 0, err
		}
		if n, _ := res.RowsAffected(); n > 0 {
			updated++
		}
	}

	if updated > 0 {
		_, _ = tx.ExecContext(ctx, s.rebind(`
			INSERT INTO rbac_audit_log (id, actor_id, actor_name, target_user_id, target_user_name, action, old_value, new_value, details, created_at)
			VALUES (?, ?, ?, ?, ?, 'area_members_assigned', '', ?, ?, ?)
		`), shortID("aud"), actor.ID, actor.Name, actor.ID, areaName, fmt.Sprintf("%d colaboradores", updated), fmt.Sprintf("Alocação setorial em lote: %d colaboradores vinculados à Área '%s'", updated, areaName), nowStr)
	}

	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return updated, nil
}

// ============================================================================
// Multidisciplinary Cross-Area Groups (org_groups + org_group_members)
// ============================================================================

func (s *Store) ListOrgGroups(ctx context.Context) ([]models.OrgGroup, error) {
	nowStr := formatTimeUTC(time.Now().UTC())
	_ = s.ensureAreasAndGroups(ctx, nowStr)

	gRows, err := s.db.QueryContext(ctx, `
		SELECT id, name, slug, description, color, created_by, created_at, updated_at
		FROM org_groups
		ORDER BY name ASC
	`)
	if err != nil {
		return nil, err
	}
	defer gRows.Close()

	groups := make([]models.OrgGroup, 0, 12)
	idxByID := make(map[string]int)
	for gRows.Next() {
		var g models.OrgGroup
		var createdRaw, updatedRaw any
		if err := gRows.Scan(&g.ID, &g.Name, &g.Slug, &g.Description, &g.Color, &g.CreatedBy, &createdRaw, &updatedRaw); err != nil {
			return nil, err
		}
		g.CreatedAt = scanTimeStr(createdRaw)
		g.UpdatedAt = scanTimeStr(updatedRaw)
		g.Members = []models.OrgGroupMember{}
		g.AreaBreakdown = map[string]int{}
		idxByID[g.ID] = len(groups)
		groups = append(groups, g)
	}
	if err := gRows.Err(); err != nil {
		return nil, err
	}
	if len(groups) == 0 {
		return groups, nil
	}

	mRows, err := s.db.QueryContext(ctx, `
		SELECT gm.group_id, u.id, u.name, u.email, u.initials, u.area, u.active, gm.added_at
		FROM org_group_members gm
		JOIN users u ON u.id = gm.user_id
		ORDER BY u.area ASC, u.name ASC
	`)
	if err != nil {
		return nil, err
	}
	defer mRows.Close()

	for mRows.Next() {
		var gid string
		var m models.OrgGroupMember
		var addedRaw any
		if err := mRows.Scan(&gid, &m.UserID, &m.Name, &m.Email, &m.Initials, &m.Area, &m.Active, &addedRaw); err != nil {
			return nil, err
		}
		m.AddedAt = scanTimeStr(addedRaw)
		if idx, ok := idxByID[gid]; ok {
			groups[idx].Members = append(groups[idx].Members, m)
			areaKey := strings.TrimSpace(m.Area)
			if areaKey == "" {
				areaKey = "Corporativo"
			}
			groups[idx].AreaBreakdown[areaKey]++
			groups[idx].MemberCount = len(groups[idx].Members)
		}
	}
	return groups, mRows.Err()
}

func (s *Store) getOrgGroupByID(ctx context.Context, groupID string) (*models.OrgGroup, error) {
	all, err := s.ListOrgGroups(ctx)
	if err != nil {
		return nil, err
	}
	for i := range all {
		if all[i].ID == groupID {
			return &all[i], nil
		}
	}
	return nil, ErrNotFound
}

func (s *Store) CreateOrgGroup(ctx context.Context, actor *models.User, name, description, color string, userIDs []string) (*models.OrgGroup, error) {
	if actor == nil || !actor.IsMainAdmin {
		return nil, ErrForbidden
	}
	cleanName := strings.TrimSpace(name)
	if cleanName == "" {
		return nil, fmt.Errorf("%w: nome do Grupo é obrigatório", ErrInvalidInput)
	}
	slug := slugifyKey(cleanName, false)
	if slug == "" {
		slug = shortID("grp")
	}
	cleanColor := strings.TrimSpace(color)
	if cleanColor == "" {
		cleanColor = "#6467C1"
	}

	var existing int
	_ = s.db.QueryRowContext(ctx, s.rebind(`SELECT COUNT(*) FROM org_groups WHERE LOWER(name) = LOWER(?) OR LOWER(slug) = LOWER(?)`), cleanName, slug).Scan(&existing)
	if existing > 0 {
		return nil, fmt.Errorf("%w: já existe um Grupo com o nome '%s'", ErrConflict, cleanName)
	}

	nowStr := formatTimeUTC(time.Now().UTC())
	groupID := shortID("grp")

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	insGrp := s.rebind(`INSERT INTO org_groups (id, name, slug, description, color, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
	if _, err := tx.ExecContext(ctx, insGrp, groupID, cleanName, slug, strings.TrimSpace(description), cleanColor, actor.Email, nowStr, nowStr); err != nil {
		return nil, err
	}

	insMem := s.rebind(`INSERT INTO org_group_members (group_id, user_id, added_by, added_at) VALUES (?, ?, ?, ?)`)
	seen := make(map[string]bool, len(userIDs))
	addedCount := 0
	for _, rawUID := range userIDs {
		uid := strings.TrimSpace(rawUID)
		if uid == "" || seen[uid] {
			continue
		}
		seen[uid] = true
		var userExists int
		_ = tx.QueryRowContext(ctx, s.rebind(`SELECT COUNT(*) FROM users WHERE id = ?`), uid).Scan(&userExists)
		if userExists > 0 {
			if _, err := tx.ExecContext(ctx, insMem, groupID, uid, actor.Email, nowStr); err != nil {
				return nil, err
			}
			addedCount++
		}
	}

	_, _ = tx.ExecContext(ctx, s.rebind(`
		INSERT INTO rbac_audit_log (id, actor_id, actor_name, target_user_id, target_user_name, action, old_value, new_value, details, created_at)
		VALUES (?, ?, ?, ?, ?, 'group_created', '', ?, ?, ?)
	`), shortID("aud"), actor.ID, actor.Name, actor.ID, cleanName, fmt.Sprintf("%d membros", addedCount), fmt.Sprintf("Grupo multidisciplinar '%s' criado com %d integrantes", cleanName, addedCount), nowStr)

	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return s.getOrgGroupByID(ctx, groupID)
}

func (s *Store) UpdateOrgGroup(ctx context.Context, actor *models.User, groupID string, name, description, color *string) (*models.OrgGroup, error) {
	if actor == nil || !actor.IsMainAdmin {
		return nil, ErrForbidden
	}
	cur, err := s.getOrgGroupByID(ctx, strings.TrimSpace(groupID))
	if err != nil {
		return nil, err
	}

	nextName := cur.Name
	nextSlug := cur.Slug
	if name != nil && strings.TrimSpace(*name) != "" {
		nextName = strings.TrimSpace(*name)
		nextSlug = slugifyKey(nextName, false)
	}
	nextDesc := cur.Description
	if description != nil {
		nextDesc = strings.TrimSpace(*description)
	}
	nextColor := cur.Color
	if color != nil && strings.TrimSpace(*color) != "" {
		nextColor = strings.TrimSpace(*color)
	}

	if !strings.EqualFold(nextName, cur.Name) {
		var dup int
		_ = s.db.QueryRowContext(ctx, s.rebind(`SELECT COUNT(*) FROM org_groups WHERE (LOWER(name) = LOWER(?) OR LOWER(slug) = LOWER(?)) AND id <> ?`), nextName, nextSlug, cur.ID).Scan(&dup)
		if dup > 0 {
			return nil, fmt.Errorf("%w: já existe outro Grupo com o nome '%s'", ErrConflict, nextName)
		}
	}

	nowStr := formatTimeUTC(time.Now().UTC())
	if _, err := s.db.ExecContext(ctx, s.rebind(`UPDATE org_groups SET name = ?, slug = ?, description = ?, color = ?, updated_at = ? WHERE id = ?`), nextName, nextSlug, nextDesc, nextColor, nowStr, cur.ID); err != nil {
		return nil, err
	}
	return s.getOrgGroupByID(ctx, cur.ID)
}

func (s *Store) SetOrgGroupMembers(ctx context.Context, actor *models.User, groupID string, userIDs []string) (*models.OrgGroup, error) {
	if actor == nil || !actor.IsMainAdmin {
		return nil, ErrForbidden
	}
	cur, err := s.getOrgGroupByID(ctx, strings.TrimSpace(groupID))
	if err != nil {
		return nil, err
	}

	nowStr := formatTimeUTC(time.Now().UTC())
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.ExecContext(ctx, s.rebind(`DELETE FROM org_group_members WHERE group_id = ?`), cur.ID); err != nil {
		return nil, err
	}

	insMem := s.rebind(`INSERT INTO org_group_members (group_id, user_id, added_by, added_at) VALUES (?, ?, ?, ?)`)
	seen := make(map[string]bool, len(userIDs))
	added := 0
	for _, rawUID := range userIDs {
		uid := strings.TrimSpace(rawUID)
		if uid == "" || seen[uid] {
			continue
		}
		seen[uid] = true
		var userExists int
		_ = tx.QueryRowContext(ctx, s.rebind(`SELECT COUNT(*) FROM users WHERE id = ?`), uid).Scan(&userExists)
		if userExists > 0 {
			if _, err := tx.ExecContext(ctx, insMem, cur.ID, uid, actor.Email, nowStr); err != nil {
				return nil, err
			}
			added++
		}
	}

	_, _ = tx.ExecContext(ctx, s.rebind(`UPDATE org_groups SET updated_at = ? WHERE id = ?`), nowStr, cur.ID)
	_, _ = tx.ExecContext(ctx, s.rebind(`
		INSERT INTO rbac_audit_log (id, actor_id, actor_name, target_user_id, target_user_name, action, old_value, new_value, details, created_at)
		VALUES (?, ?, ?, ?, ?, 'group_members_updated', ?, ?, ?, ?)
	`), shortID("aud"), actor.ID, actor.Name, actor.ID, cur.Name, fmt.Sprintf("%d membros", cur.MemberCount), fmt.Sprintf("%d membros", added), fmt.Sprintf("Composição do grupo '%s' atualizada (%d integrantes selecionados)", cur.Name, added), nowStr)

	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return s.getOrgGroupByID(ctx, cur.ID)
}

func (s *Store) DeleteOrgGroup(ctx context.Context, actor *models.User, groupID string) error {
	if actor == nil || !actor.IsMainAdmin {
		return ErrForbidden
	}
	cur, err := s.getOrgGroupByID(ctx, strings.TrimSpace(groupID))
	if err != nil {
		return err
	}
	nowStr := formatTimeUTC(time.Now().UTC())
	if _, err := s.db.ExecContext(ctx, s.rebind(`DELETE FROM org_groups WHERE id = ?`), cur.ID); err != nil {
		return err
	}
	_, _ = s.db.ExecContext(ctx, s.rebind(`
		INSERT INTO rbac_audit_log (id, actor_id, actor_name, target_user_id, target_user_name, action, old_value, new_value, details, created_at)
		VALUES (?, ?, ?, ?, ?, 'group_deleted', ?, '', ?, ?)
	`), shortID("aud"), actor.ID, actor.Name, actor.ID, cur.Name, fmt.Sprintf("%d membros", cur.MemberCount), fmt.Sprintf("Grupo multidisciplinar '%s' removido", cur.Name), nowStr)
	return nil
}

// GrantOrgGroupToSpace grants all members of a multidisciplinary Group access ('editor' or 'user') to a Space in one step.
func (s *Store) GrantOrgGroupToSpace(ctx context.Context, actor *models.User, groupID, spaceKey, spaceRole string) (int, error) {
	if actor == nil || !actor.IsMainAdmin {
		return 0, ErrForbidden
	}
	if spaceRole != "editor" && spaceRole != "user" && spaceRole != "space_admin" {
		return 0, fmt.Errorf("%w: papel de espaço inválido (%s)", ErrInvalidInput, spaceRole)
	}
	sp, err := s.GetSpace(ctx, spaceKey)
	if err != nil {
		return 0, err
	}
	grp, err := s.getOrgGroupByID(ctx, strings.TrimSpace(groupID))
	if err != nil {
		return 0, err
	}

	granted := 0
	emails := make([]string, 0, len(grp.Members))
	for _, m := range grp.Members {
		if models.IsMainAdminEmail(m.Email) {
			continue
		}
		emails = append(emails, m.Email)
	}
	sort.Strings(emails)

	for _, email := range emails {
		if _, _, err := s.UpsertSpaceMember(ctx, actor, sp.Key, email, "", "", spaceRole); err == nil {
			granted++
		}
	}
	return granted, nil
}
