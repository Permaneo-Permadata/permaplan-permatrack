package db

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode"

	"github.com/permaneo/permaplan-api/internal/models"
)

func globalRoleRank(r string) int {
	switch r {
	case "admin":
		return 4
	case "manager":
		return 3
	case "edit":
		return 2
	case "viewer":
		return 1
	default:
		return 0
	}
}

func isValidSpaceRole(r string) bool {
	switch r {
	case "space_admin", "editor", "user":
		return true
	default:
		return false
	}
}

func spaceRoleToSuggestedGlobal(spaceRole string) string {
	switch spaceRole {
	case "space_admin":
		return "manager"
	case "editor":
		return "edit"
	default:
		return "viewer"
	}
}

func friendlyNameFromEmail(email string) string {
	email = models.NormalizeEmail(email)
	at := strings.IndexByte(email, '@')
	local := email
	if at > 0 {
		local = email[:at]
	}
	parts := strings.FieldsFunc(local, func(r rune) bool {
		return r == '.' || r == '_' || r == '-' || r == '+'
	})
	if len(parts) == 0 {
		return "Colaborador"
	}
	titled := make([]string, 0, len(parts))
	for _, p := range parts {
		runes := []rune(p)
		if len(runes) == 0 {
			continue
		}
		runes[0] = unicode.ToUpper(runes[0])
		titled = append(titled, string(runes))
	}
	if len(titled) == 0 {
		return "Colaborador"
	}
	return strings.Join(titled, " ")
}

func enrichUser(u *models.User) {
	if u == nil {
		return
	}
	u.Email = models.NormalizeEmail(u.Email)
	u.IsMainAdmin = models.IsMainAdminEmail(u.Email)
	if u.IsMainAdmin {
		u.Role = "admin"
		u.Active = true
	}
}

func (s *Store) ensureActiveUserTx(ctx context.Context, tx *sql.Tx, email, name, area, suggestedGlobalRole, nowStr string) (models.User, error) {
	email = models.NormalizeEmail(email)
	if email == "" || !strings.Contains(email, "@") {
		return models.User{}, fmt.Errorf("%w: e-mail inválido (%s)", ErrInvalidInput, email)
	}

	selQ := s.rebind(`SELECT id, name, email, initials, area, role, active, created_at FROM users WHERE LOWER(email) = LOWER(?)`)
	var cur models.User
	var createdRaw any
	err := tx.QueryRowContext(ctx, selQ, email).Scan(
		&cur.ID, &cur.Name, &cur.Email, &cur.Initials, &cur.Area, &cur.Role, &cur.Active, &createdRaw,
	)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return models.User{}, err
	}

	if err == nil {
		cur.CreatedAt = scanTimeStr(createdRaw)
		newName := cur.Name
		trimmedName := strings.TrimSpace(name)
		if trimmedName != "" && (!models.IsMainAdminEmail(email) || newName == "") {
			newName = trimmedName
		}
		newInitials := computeInitials(newName)
		newArea := cur.Area
		if strings.TrimSpace(area) != "" {
			newArea = strings.TrimSpace(area)
		}
		newRole := cur.Role
		if models.IsMainAdminEmail(email) {
			newRole = "admin"
		} else {
			if newRole == "admin" {
				newRole = "manager"
			}
			if suggestedGlobalRole != "" && globalRoleRank(suggestedGlobalRole) > globalRoleRank(newRole) && suggestedGlobalRole != "admin" {
				newRole = suggestedGlobalRole
			}
		}

		updQ := s.rebind(`UPDATE users SET name = ?, email = ?, initials = ?, area = ?, role = ?, active = ?, updated_at = ? WHERE id = ?`)
		if _, err := tx.ExecContext(ctx, updQ, newName, email, newInitials, newArea, newRole, true, nowStr, cur.ID); err != nil {
			return models.User{}, err
		}
		cur.Name = newName
		cur.Email = email
		cur.Initials = newInitials
		cur.Area = newArea
		cur.Role = newRole
		cur.Active = true
		enrichUser(&cur)
		return cur, nil
	}

	newName := strings.TrimSpace(name)
	if newName == "" {
		newName = friendlyNameFromEmail(email)
	}
	newInitials := computeInitials(newName)
	newArea := strings.TrimSpace(area)
	if newArea == "" {
		newArea = "Geral"
	}
	newRole := "viewer"
	if models.IsMainAdminEmail(email) {
		newRole = "admin"
	} else if suggestedGlobalRole != "" && isValidRole(suggestedGlobalRole) && suggestedGlobalRole != "admin" {
		newRole = suggestedGlobalRole
	}

	uid := shortID("usr")
	insQ := s.rebind(`INSERT INTO users (id, name, email, initials, area, role, active, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, '', ?, ?)`)
	if _, err := tx.ExecContext(ctx, insQ, uid, newName, email, newInitials, newArea, newRole, true, nowStr, nowStr); err != nil {
		return models.User{}, err
	}
	created := models.User{
		ID:        uid,
		Name:      newName,
		Email:     email,
		Initials:  newInitials,
		Area:      newArea,
		Role:      newRole,
		Active:    true,
		CreatedAt: nowStr,
	}
	enrichUser(&created)
	return created, nil
}

// UpsertCorporateUser creates or reactivates (active=true) a user signing in via Google OIDC or corporate SSO.
func (s *Store) UpsertCorporateUser(ctx context.Context, email, name, area string) (*models.User, error) {
	email = models.NormalizeEmail(email)
	nowStr := formatTimeUTC(time.Now())

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	// Check if user already has a highest space_role in space_memberships so global badge aligns
	var suggested string
	rows, err := tx.QueryContext(ctx, s.rebind(`SELECT space_role FROM space_memberships WHERE LOWER(user_email) = LOWER(?)`), email)
	if err == nil {
		for rows.Next() {
			var sr string
			if rows.Scan(&sr) == nil {
				cand := spaceRoleToSuggestedGlobal(sr)
				if globalRoleRank(cand) > globalRoleRank(suggested) {
					suggested = cand
				}
			}
		}
		_ = rows.Close()
	}

	u, err := s.ensureActiveUserTx(ctx, tx, email, name, area, suggested, nowStr)
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return &u, nil
}

// HasAnySpaceMembership checks whether an email has been pre-delegated to at least one Space.
func (s *Store) HasAnySpaceMembership(ctx context.Context, email string) (bool, error) {
	email = models.NormalizeEmail(email)
	if email == "" {
		return false, nil
	}
	var cnt int
	err := s.db.QueryRowContext(ctx, s.rebind(`SELECT COUNT(*) FROM space_memberships WHERE LOWER(user_email) = LOWER(?)`), email).Scan(&cnt)
	if err != nil {
		return false, err
	}
	return cnt > 0, nil
}

func (s *Store) DeleteSession(ctx context.Context, token string) error {
	if strings.TrimSpace(token) == "" {
		return nil
	}
	_, err := s.db.ExecContext(ctx, s.rebind(`DELETE FROM sessions WHERE token = ?`), strings.TrimSpace(token))
	return err
}

func (s *Store) DeleteUserAdmin(ctx context.Context, actor *models.User, targetID string) error {
	if targetID == "usr_vp" || targetID == "usr_gp" || models.IsMainAdminEmail(targetID) {
		return ErrMainAdminProtected
	}
	u, err := s.GetUserByID(ctx, targetID)
	if err != nil {
		return err
	}
	if models.IsMainAdminEmail(u.Email) {
		return ErrMainAdminProtected
	}
	f := false
	_, err = s.UpdateUserAdmin(ctx, actor, targetID, nil, &f, nil, nil)
	return err
}

// ============================================================================
// Multi-Space Isolation & Space Memberships
// ============================================================================

func (s *Store) loadSpaceCoOwnersMap(ctx context.Context) (map[string][]string, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT space_key, user_email FROM space_memberships WHERE space_role = 'space_admin' ORDER BY created_at ASC, user_email ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make(map[string][]string)
	for rows.Next() {
		var sk, em string
		if err := rows.Scan(&sk, &em); err != nil {
			return nil, err
		}
		skUpper := strings.ToUpper(sk)
		out[skUpper] = append(out[skUpper], models.NormalizeEmail(em))
	}
	return out, rows.Err()
}

// GetEffectiveSpaceRole returns "main_admin", "space_admin", "editor", "user", or "" (no access).
// For Main Admins, returns ErrNotFound if the space itself does not exist.
func (s *Store) GetEffectiveSpaceRole(ctx context.Context, u *models.User, spaceKey string) (string, error) {
	if u == nil || !u.Active {
		return "", nil
	}
	if models.IsMainAdminEmail(u.Email) {
		if _, err := s.GetSpace(ctx, spaceKey); err != nil {
			return "", err
		}
		return "main_admin", nil
	}
	q := s.rebind(`
		SELECT m.space_role
		FROM space_memberships m
		JOIN spaces sp ON sp.key = m.space_key
		WHERE UPPER(m.space_key) = UPPER(?) AND LOWER(m.user_email) = LOWER(?)
	`)
	var role string
	err := s.db.QueryRowContext(ctx, q, strings.TrimSpace(spaceKey), models.NormalizeEmail(u.Email)).Scan(&role)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	return role, nil
}

// ListSpacesForUser returns all spaces for Main Admins, or strictly the spaces delegated to user.Email.
func (s *Store) ListSpacesForUser(ctx context.Context, u *models.User) ([]models.Space, error) {
	allSpaces, err := s.ListSpaces(ctx)
	if err != nil {
		return nil, err
	}
	coOwnersMap, err := s.loadSpaceCoOwnersMap(ctx)
	if err != nil {
		return nil, err
	}

	if models.IsMainAdminEmail(u.Email) {
		out := make([]models.Space, 0, len(allSpaces))
		for _, sp := range allSpaces {
			sp.MyRole = "main_admin"
			sp.CoOwners = coOwnersMap[strings.ToUpper(sp.Key)]
			if sp.CoOwners == nil {
				sp.CoOwners = []string{}
			}
			out = append(out, sp)
		}
		return out, nil
	}

	rows, err := s.db.QueryContext(ctx, s.rebind(`SELECT space_key, space_role FROM space_memberships WHERE LOWER(user_email) = LOWER(?)`), models.NormalizeEmail(u.Email))
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	roleBySpace := make(map[string]string)
	for rows.Next() {
		var sk, sr string
		if err := rows.Scan(&sk, &sr); err != nil {
			return nil, err
		}
		roleBySpace[strings.ToUpper(sk)] = sr
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	out := make([]models.Space, 0, len(roleBySpace))
	for _, sp := range allSpaces {
		skUpper := strings.ToUpper(sp.Key)
		myRole, ok := roleBySpace[skUpper]
		if !ok {
			continue
		}
		sp.MyRole = myRole
		sp.CoOwners = coOwnersMap[skUpper]
		if sp.CoOwners == nil {
			sp.CoOwners = []string{}
		}
		out = append(out, sp)
	}
	return out, nil
}

// CreateSpace creates a new isolated Space populated with the 7 Default Statuses and 3 Default Priorities.
// Creator (actor) is always the automatic Owner/Admin, and optional extraMembers may be added during creation.
func (s *Store) CreateSpace(ctx context.Context, actor *models.User, key, name, description, ownerEmail, ownerName string, extraMembers ...models.SpaceMemberInput) (*models.Space, error) {
	if actor == nil || !models.IsMainAdminEmail(actor.Email) {
		return nil, fmt.Errorf("%w: somente Main Admins podem criar espaços", ErrForbidden)
	}
	name = strings.TrimSpace(name)
	if name == "" {
		return nil, fmt.Errorf("%w: nome do espaço é obrigatório", ErrInvalidInput)
	}
	key = strings.TrimSpace(key)
	if key == "" {
		key = slugifyKey(name, true)
	} else {
		key = slugifyKey(key, true)
	}
	if len(key) < 2 || len(key) > 20 {
		return nil, fmt.Errorf("%w: chave do espaço deve ter entre 2 e 20 caracteres alfanuméricos", ErrInvalidInput)
	}
	ownerEmail = models.NormalizeEmail(ownerEmail)
	if ownerEmail != "" && !strings.Contains(ownerEmail, "@") {
		return nil, fmt.Errorf("%w: owner_email inválido", ErrInvalidInput)
	}

	if existing, err := s.GetSpace(ctx, key); err == nil && existing != nil {
		return nil, fmt.Errorf("%w: espaço '%s' já existe", ErrConflict, key)
	}

	nowStr := formatTimeUTC(time.Now())
	defaultWidgets := `["kpis_7d","donuts_row","sla_health","hours_allocation"]`
	spID := shortID("sp")

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	insSpace := s.rebind(`INSERT INTO spaces (id, key, name, description, next_seq, widget_order, created_at) VALUES (?, ?, ?, ?, 1, ?, ?)`)
	if _, err := tx.ExecContext(ctx, insSpace, spID, key, name, strings.TrimSpace(description), defaultWidgets, nowStr); err != nil {
		return nil, err
	}

	insStatus := s.rebind(`INSERT INTO space_statuses (id, space_key, key, label, color, position, sla_behavior, requires_note, wip_limit) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
	for _, st := range models.DefaultSpaceStatuses() {
		if _, err := tx.ExecContext(ctx, insStatus, shortID("st"), key, st.Key, st.Label, st.Color, st.Position, st.SLABehavior, st.RequiresNote, st.WIPLimit); err != nil {
			return nil, err
		}
	}

	insPrio := s.rebind(`INSERT INTO space_priorities (id, space_key, key, label, color, position) VALUES (?, ?, ?, ?, ?, ?)`)
	for _, pr := range models.DefaultSpacePriorities() {
		if _, err := tx.ExecContext(ctx, insPrio, shortID("pr"), key, pr.Key, pr.Label, pr.Color, pr.Position); err != nil {
			return nil, err
		}
	}

	coOwners := []string{}
	seenEmails := map[string]bool{}
	creatorEmail := models.NormalizeEmail(actor.Email)
	seenEmails[creatorEmail] = true

	addMemberTx := func(rawEmail, rawName, rawRole string) error {
		em := models.NormalizeEmail(rawEmail)
		if em == "" || !strings.Contains(em, "@") || seenEmails[em] || models.IsMainAdminEmail(em) {
			return nil
		}
		seenEmails[em] = true
		role := strings.ToLower(strings.TrimSpace(rawRole))
		if role != "space_admin" && role != "editor" && role != "user" {
			role = "user"
		}
		u, err := s.ensureActiveUserTx(ctx, tx, em, rawName, name, "edit", nowStr)
		if err != nil {
			return err
		}
		insMem := s.rebind(`INSERT INTO space_memberships (id, space_key, user_email, space_role, granted_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
		if _, err := tx.ExecContext(ctx, insMem, shortID("sm"), key, em, role, creatorEmail, nowStr, nowStr); err != nil {
			return err
		}
		audQ := s.rebind(`INSERT INTO rbac_audit_log (id, actor_id, actor_name, target_user_id, target_user_name, action, old_value, new_value, details, created_at) VALUES (?, ?, ?, ?, ?, 'space_member_added', '', ?, ?, ?)`)
		_, _ = tx.ExecContext(ctx, audQ, shortID("aud"), actor.ID, actor.Name, u.ID, u.Name, role, fmt.Sprintf("Membro (%s) adicionado na criação do espaço %s", role, key), nowStr)
		if role == "space_admin" {
			coOwners = append(coOwners, em)
		}
		return nil
	}

	if ownerEmail != "" {
		if err := addMemberTx(ownerEmail, ownerName, "space_admin"); err != nil {
			return nil, err
		}
	}
	for _, m := range extraMembers {
		if err := addMemberTx(m.Email, m.Name, m.SpaceRole); err != nil {
			return nil, err
		}
	}

	if err := tx.Commit(); err != nil {
		return nil, err
	}

	return &models.Space{
		ID:          spID,
		Key:         key,
		Name:        name,
		Description: strings.TrimSpace(description),
		MyRole:      "main_admin",
		CoOwners:    coOwners,
		NextSeq:     1,
		WidgetOrder: []string{"kpis_7d", "donuts_row", "sla_health", "hours_allocation"},
	}, nil
}

func (s *Store) DeleteSpace(ctx context.Context, actor *models.User, spaceKey string) error {
	if actor == nil || !models.IsMainAdminEmail(actor.Email) {
		return fmt.Errorf("%w: somente Main Admins podem excluir espaços", ErrForbidden)
	}
	sp, err := s.GetSpace(ctx, spaceKey)
	if err != nil {
		return err
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	queries := []string{
		`DELETE FROM permatrack_worklogs WHERE space_key = ?`,
		`DELETE FROM issue_activity_ledger WHERE space_key = ?`,
		`DELETE FROM item_comments WHERE item_id IN (SELECT id FROM work_items WHERE space_key = ?)`,
		`UPDATE work_items SET parent_id = NULL WHERE space_key = ?`,
		`DELETE FROM work_items WHERE space_key = ?`,
		`DELETE FROM custom_field_defs WHERE space_key = ?`,
		`DELETE FROM space_priorities WHERE space_key = ?`,
		`DELETE FROM space_statuses WHERE space_key = ?`,
		`DELETE FROM space_memberships WHERE space_key = ?`,
		`DELETE FROM spaces WHERE key = ?`,
	}
	for _, q := range queries {
		if _, err := tx.ExecContext(ctx, s.rebind(q), sp.Key); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (s *Store) listMembersInternal(ctx context.Context, spaceKey string) ([]models.SpaceMember, error) {
	q := s.rebind(`
		SELECT
			m.id, m.space_key, m.user_email,
			COALESCE(u.id, ''), COALESCE(u.name, ''), COALESCE(u.initials, ''), COALESCE(u.area, ''),
			COALESCE(u.active, true),
			m.space_role, m.granted_by, m.created_at, m.updated_at
		FROM space_memberships m
		LEFT JOIN users u ON LOWER(u.email) = LOWER(m.user_email)
		WHERE m.space_key = ?
		ORDER BY CASE m.space_role WHEN 'space_admin' THEN 1 WHEN 'editor' THEN 2 ELSE 3 END,
		         COALESCE(u.name, m.user_email) ASC
	`)
	if s.driver != "postgres" {
		q = `
		SELECT
			m.id, m.space_key, m.user_email,
			COALESCE(u.id, ''), COALESCE(u.name, ''), COALESCE(u.initials, ''), COALESCE(u.area, ''),
			COALESCE(u.active, 1),
			m.space_role, m.granted_by, m.created_at, m.updated_at
		FROM space_memberships m
		LEFT JOIN users u ON LOWER(u.email) = LOWER(m.user_email)
		WHERE m.space_key = ?
		ORDER BY CASE m.space_role WHEN 'space_admin' THEN 1 WHEN 'editor' THEN 2 ELSE 3 END,
		         COALESCE(u.name, m.user_email) ASC
		`
	}
	rows, err := s.db.QueryContext(ctx, q, spaceKey)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]models.SpaceMember, 0, 8)
	for rows.Next() {
		var m models.SpaceMember
		var creRaw, updRaw any
		if err := rows.Scan(
			&m.ID, &m.SpaceKey, &m.UserEmail,
			&m.UserID, &m.Name, &m.Initials, &m.Area,
			&m.Active,
			&m.SpaceRole, &m.GrantedBy, &creRaw, &updRaw,
		); err != nil {
			return nil, err
		}
		m.UserEmail = models.NormalizeEmail(m.UserEmail)
		if m.Name == "" {
			m.Name = friendlyNameFromEmail(m.UserEmail)
		}
		if m.Initials == "" {
			m.Initials = computeInitials(m.Name)
		}
		m.CreatedAt = scanTimeStr(creRaw)
		m.UpdatedAt = scanTimeStr(updRaw)
		out = append(out, m)
	}
	return out, rows.Err()
}

func (s *Store) ListSpaceMembers(ctx context.Context, spaceKey string) (string, []models.User, []models.SpaceMember, error) {
	sp, err := s.GetSpace(ctx, spaceKey)
	if err != nil {
		return "", nil, nil, err
	}
	allUsers, err := s.ListUsers(ctx, false)
	if err != nil {
		return "", nil, nil, err
	}
	mainAdmins := make([]models.User, 0, 2)
	for _, u := range allUsers {
		if models.IsMainAdminEmail(u.Email) {
			mainAdmins = append(mainAdmins, u)
		}
	}
	members, err := s.listMembersInternal(ctx, sp.Key)
	if err != nil {
		return "", nil, nil, err
	}
	return sp.Key, mainAdmins, members, nil
}

func (s *Store) ListAllSpaceMemberships(ctx context.Context) ([]models.SpaceMember, error) {
	q := `
		SELECT
			m.id, m.space_key, m.user_email,
			COALESCE(u.id, ''), COALESCE(u.name, ''), COALESCE(u.initials, ''), COALESCE(u.area, ''),
			COALESCE(u.active, true),
			m.space_role, m.granted_by, m.created_at, m.updated_at
		FROM space_memberships m
		LEFT JOIN users u ON LOWER(u.email) = LOWER(m.user_email)
		ORDER BY m.space_key ASC,
		         CASE m.space_role WHEN 'space_admin' THEN 1 WHEN 'editor' THEN 2 ELSE 3 END,
		         COALESCE(u.name, m.user_email) ASC
	`
	if s.driver != "postgres" {
		q = `
		SELECT
			m.id, m.space_key, m.user_email,
			COALESCE(u.id, ''), COALESCE(u.name, ''), COALESCE(u.initials, ''), COALESCE(u.area, ''),
			COALESCE(u.active, 1),
			m.space_role, m.granted_by, m.created_at, m.updated_at
		FROM space_memberships m
		LEFT JOIN users u ON LOWER(u.email) = LOWER(m.user_email)
		ORDER BY m.space_key ASC,
		         CASE m.space_role WHEN 'space_admin' THEN 1 WHEN 'editor' THEN 2 ELSE 3 END,
		         COALESCE(u.name, m.user_email) ASC
		`
	}
	rows, err := s.db.QueryContext(ctx, q)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]models.SpaceMember, 0, 16)
	for rows.Next() {
		var m models.SpaceMember
		var creRaw, updRaw any
		if err := rows.Scan(
			&m.ID, &m.SpaceKey, &m.UserEmail,
			&m.UserID, &m.Name, &m.Initials, &m.Area,
			&m.Active,
			&m.SpaceRole, &m.GrantedBy, &creRaw, &updRaw,
		); err != nil {
			return nil, err
		}
		m.UserEmail = models.NormalizeEmail(m.UserEmail)
		if m.Name == "" {
			m.Name = friendlyNameFromEmail(m.UserEmail)
		}
		if m.Initials == "" {
			m.Initials = computeInitials(m.Name)
		}
		m.CreatedAt = scanTimeStr(creRaw)
		m.UpdatedAt = scanTimeStr(updRaw)
		out = append(out, m)
	}
	return out, rows.Err()
}

func (s *Store) isTargetIdentifierMainAdmin(ctx context.Context, idOrEmail string) bool {
	trimmed := strings.TrimSpace(idOrEmail)
	if trimmed == "" {
		return false
	}
	if trimmed == "usr_vp" || trimmed == "usr_gp" || models.IsMainAdminEmail(trimmed) {
		return true
	}
	if u, err := s.GetUserByID(ctx, trimmed); err == nil && models.IsMainAdminEmail(u.Email) {
		return true
	}
	return false
}

func (s *Store) UpsertSpaceMember(ctx context.Context, actor *models.User, spaceKey, email, name, area, spaceRole string) (*models.SpaceMember, []models.SpaceMember, error) {
	sp, err := s.GetSpace(ctx, spaceKey)
	if err != nil {
		return nil, nil, err
	}
	email = models.NormalizeEmail(email)
	if email == "" || !strings.Contains(email, "@") {
		return nil, nil, fmt.Errorf("%w: e-mail corporativo válido é obrigatório", ErrInvalidInput)
	}
	spaceRole = strings.TrimSpace(spaceRole)
	if !isValidSpaceRole(spaceRole) {
		return nil, nil, fmt.Errorf("%w: space_role inválido (%s); use space_admin, editor ou user", ErrInvalidInput, spaceRole)
	}

	// Lock 1: Global Main Admins are strictly immutable
	if models.IsMainAdminEmail(email) {
		return nil, nil, ErrMainAdminProtected
	}
	isActorMainAdmin := actor != nil && models.IsMainAdminEmail(actor.Email)

	// Lock 2: Only Main Admins can delegate space_admin
	if spaceRole == "space_admin" && !isActorMainAdmin {
		return nil, nil, fmt.Errorf("%w: Somente Vinicius Pinheiro e Guilherme Pandur podem delegar Admins de Espaço", ErrForbidden)
	}

	nowStr := formatTimeUTC(time.Now())
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, nil, err
	}
	defer func() { _ = tx.Rollback() }()

	// Lock 3: Check if target is already space_admin in this space and actor is not Main Admin
	var existingID, existingRole string
	chkQ := s.rebind(`SELECT id, space_role FROM space_memberships WHERE space_key = ? AND LOWER(user_email) = LOWER(?)`)
	chkErr := tx.QueryRowContext(ctx, chkQ, sp.Key, email).Scan(&existingID, &existingRole)
	if chkErr != nil && !errors.Is(chkErr, sql.ErrNoRows) {
		return nil, nil, chkErr
	}
	if chkErr == nil && existingRole == "space_admin" && !isActorMainAdmin {
		return nil, nil, fmt.Errorf("%w: Somente Vinicius Pinheiro e Guilherme Pandur podem alterar um Admin de Espaço", ErrForbidden)
	}

	targetUser, err := s.ensureActiveUserTx(ctx, tx, email, name, area, spaceRoleToSuggestedGlobal(spaceRole), nowStr)
	if err != nil {
		return nil, nil, err
	}

	grantedBy := ""
	if actor != nil {
		grantedBy = models.NormalizeEmail(actor.Email)
	}

	memberID := existingID
	if errors.Is(chkErr, sql.ErrNoRows) {
		memberID = shortID("sm")
		insQ := s.rebind(`INSERT INTO space_memberships (id, space_key, user_email, space_role, granted_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
		if _, err := tx.ExecContext(ctx, insQ, memberID, sp.Key, email, spaceRole, grantedBy, nowStr, nowStr); err != nil {
			return nil, nil, err
		}
	} else {
		updQ := s.rebind(`UPDATE space_memberships SET user_email = ?, space_role = ?, granted_by = ?, updated_at = ? WHERE id = ?`)
		if _, err := tx.ExecContext(ctx, updQ, email, spaceRole, grantedBy, nowStr, memberID); err != nil {
			return nil, nil, err
		}
	}

	if actor != nil {
		audQ := s.rebind(`INSERT INTO rbac_audit_log (id, actor_id, actor_name, target_user_id, target_user_name, action, old_value, new_value, details, created_at) VALUES (?, ?, ?, ?, ?, 'space_role_upserted', ?, ?, ?, ?)`)
		_, _ = tx.ExecContext(ctx, audQ, shortID("aud"), actor.ID, actor.Name, targetUser.ID, targetUser.Name, existingRole, spaceRole, fmt.Sprintf("Permissão '%s' concedida no espaço %s", spaceRole, sp.Key), nowStr)
	}

	if err := tx.Commit(); err != nil {
		return nil, nil, err
	}

	allMembers, err := s.listMembersInternal(ctx, sp.Key)
	if err != nil {
		return nil, nil, err
	}
	var saved *models.SpaceMember
	for i := range allMembers {
		if allMembers[i].ID == memberID {
			saved = &allMembers[i]
			break
		}
	}
	if saved == nil {
		saved = &models.SpaceMember{
			ID:        memberID,
			SpaceKey:  sp.Key,
			UserEmail: email,
			UserID:    targetUser.ID,
			Name:      targetUser.Name,
			Initials:  targetUser.Initials,
			Area:      targetUser.Area,
			Active:    true,
			SpaceRole: spaceRole,
			GrantedBy: grantedBy,
			CreatedAt: nowStr,
			UpdatedAt: nowStr,
		}
	}
	return saved, allMembers, nil
}

func (s *Store) findSpaceMembershipTx(ctx context.Context, tx *sql.Tx, spaceKey, memberIDOrEmail string) (string, string, string, error) {
	q := s.rebind(`
		SELECT id, user_email, space_role
		FROM space_memberships
		WHERE space_key = ?
		  AND (
			id = ?
			OR LOWER(user_email) = LOWER(?)
			OR LOWER(user_email) IN (SELECT LOWER(email) FROM users WHERE id = ?)
		  )
	`)
	var id, email, role string
	trimmed := strings.TrimSpace(memberIDOrEmail)
	err := tx.QueryRowContext(ctx, q, spaceKey, trimmed, trimmed, trimmed).Scan(&id, &email, &role)
	if errors.Is(err, sql.ErrNoRows) {
		return "", "", "", ErrNotFound
	}
	return id, models.NormalizeEmail(email), role, err
}

func (s *Store) UpdateSpaceMemberRole(ctx context.Context, actor *models.User, spaceKey, memberIDOrEmail, newSpaceRole string) (*models.SpaceMember, []models.SpaceMember, error) {
	if s.isTargetIdentifierMainAdmin(ctx, memberIDOrEmail) {
		return nil, nil, ErrMainAdminProtected
	}
	sp, err := s.GetSpace(ctx, spaceKey)
	if err != nil {
		return nil, nil, err
	}
	newSpaceRole = strings.TrimSpace(newSpaceRole)
	if !isValidSpaceRole(newSpaceRole) {
		return nil, nil, fmt.Errorf("%w: space_role inválido (%s)", ErrInvalidInput, newSpaceRole)
	}

	isActorMainAdmin := actor != nil && models.IsMainAdminEmail(actor.Email)
	if newSpaceRole == "space_admin" && !isActorMainAdmin {
		return nil, nil, fmt.Errorf("%w: Somente Vinicius Pinheiro e Guilherme Pandur podem delegar Admins de Espaço", ErrForbidden)
	}

	nowStr := formatTimeUTC(time.Now())
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, nil, err
	}
	defer func() { _ = tx.Rollback() }()

	memID, targetEmail, curRole, err := s.findSpaceMembershipTx(ctx, tx, sp.Key, memberIDOrEmail)
	if err != nil {
		return nil, nil, err
	}
	if models.IsMainAdminEmail(targetEmail) {
		return nil, nil, ErrMainAdminProtected
	}
	if curRole == "space_admin" && !isActorMainAdmin {
		return nil, nil, fmt.Errorf("%w: Somente Vinicius Pinheiro e Guilherme Pandur podem alterar ou rebaixar um Admin de Espaço", ErrForbidden)
	}

	targetUser, err := s.ensureActiveUserTx(ctx, tx, targetEmail, "", "", spaceRoleToSuggestedGlobal(newSpaceRole), nowStr)
	if err != nil {
		return nil, nil, err
	}

	updQ := s.rebind(`UPDATE space_memberships SET space_role = ?, updated_at = ? WHERE id = ?`)
	if _, err := tx.ExecContext(ctx, updQ, newSpaceRole, nowStr, memID); err != nil {
		return nil, nil, err
	}

	if actor != nil {
		audQ := s.rebind(`INSERT INTO rbac_audit_log (id, actor_id, actor_name, target_user_id, target_user_name, action, old_value, new_value, details, created_at) VALUES (?, ?, ?, ?, ?, 'space_role_changed', ?, ?, ?, ?)`)
		_, _ = tx.ExecContext(ctx, audQ, shortID("aud"), actor.ID, actor.Name, targetUser.ID, targetUser.Name, curRole, newSpaceRole, fmt.Sprintf("Papel no espaço %s alterado de %s para %s", sp.Key, curRole, newSpaceRole), nowStr)
	}

	if err := tx.Commit(); err != nil {
		return nil, nil, err
	}

	allMembers, err := s.listMembersInternal(ctx, sp.Key)
	if err != nil {
		return nil, nil, err
	}
	var updated *models.SpaceMember
	for i := range allMembers {
		if allMembers[i].ID == memID {
			updated = &allMembers[i]
			break
		}
	}
	return updated, allMembers, nil
}

func (s *Store) RemoveSpaceMember(ctx context.Context, actor *models.User, spaceKey, memberIDOrEmail string) (string, []models.SpaceMember, error) {
	if s.isTargetIdentifierMainAdmin(ctx, memberIDOrEmail) {
		return "", nil, ErrMainAdminProtected
	}
	sp, err := s.GetSpace(ctx, spaceKey)
	if err != nil {
		return "", nil, err
	}
	isActorMainAdmin := actor != nil && models.IsMainAdminEmail(actor.Email)

	nowStr := formatTimeUTC(time.Now())
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return "", nil, err
	}
	defer func() { _ = tx.Rollback() }()

	memID, targetEmail, curRole, err := s.findSpaceMembershipTx(ctx, tx, sp.Key, memberIDOrEmail)
	if err != nil {
		return "", nil, err
	}
	if models.IsMainAdminEmail(targetEmail) {
		return "", nil, ErrMainAdminProtected
	}
	if curRole == "space_admin" && !isActorMainAdmin {
		return "", nil, fmt.Errorf("%w: Somente Vinicius Pinheiro e Guilherme Pandur podem revogar um Admin de Espaço", ErrForbidden)
	}

	if _, err := tx.ExecContext(ctx, s.rebind(`DELETE FROM space_memberships WHERE id = ?`), memID); err != nil {
		return "", nil, err
	}

	if actor != nil {
		var targetUID, targetUName string
		if uErr := tx.QueryRowContext(ctx, s.rebind(`SELECT id, name FROM users WHERE LOWER(email) = LOWER(?)`), targetEmail).Scan(&targetUID, &targetUName); uErr == nil {
			audQ := s.rebind(`INSERT INTO rbac_audit_log (id, actor_id, actor_name, target_user_id, target_user_name, action, old_value, new_value, details, created_at) VALUES (?, ?, ?, ?, ?, 'space_member_removed', ?, '', ?, ?)`)
			_, _ = tx.ExecContext(ctx, audQ, shortID("aud"), actor.ID, actor.Name, targetUID, targetUName, curRole, fmt.Sprintf("Acesso ao espaço %s revogado", sp.Key), nowStr)
		}
	}

	if err := tx.Commit(); err != nil {
		return "", nil, err
	}

	allMembers, err := s.listMembersInternal(ctx, sp.Key)
	if err != nil {
		return "", nil, err
	}
	return memID, allMembers, nil
}

// ============================================================================
// No-Code Space Schema V2 (Statuses, Priorities, Custom Fields + Safe Deletion)
// ============================================================================

func (s *Store) listPriorities(ctx context.Context, spaceKey string) ([]models.PriorityDef, error) {
	q := s.rebind(`SELECT id, key, label, color, position FROM space_priorities WHERE space_key = ? ORDER BY position ASC, id ASC`)
	rows, err := s.db.QueryContext(ctx, q, spaceKey)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]models.PriorityDef, 0, 6)
	for rows.Next() {
		var pr models.PriorityDef
		if err := rows.Scan(&pr.ID, &pr.Key, &pr.Label, &pr.Color, &pr.Position); err != nil {
			return nil, err
		}
		out = append(out, pr)
	}
	return out, rows.Err()
}

func (s *Store) GetSpaceSchemaForRole(ctx context.Context, spaceKey, myRole string) (*models.SpaceSchema, error) {
	sp, err := s.GetSpace(ctx, spaceKey)
	if err != nil {
		return nil, err
	}
	coOwnersMap, err := s.loadSpaceCoOwnersMap(ctx)
	if err == nil {
		sp.CoOwners = coOwnersMap[strings.ToUpper(sp.Key)]
	}
	if sp.CoOwners == nil {
		sp.CoOwners = []string{}
	}
	sp.MyRole = myRole

	statuses, err := s.listStatuses(ctx, sp.Key)
	if err != nil {
		return nil, err
	}
	priorities, err := s.listPriorities(ctx, sp.Key)
	if err != nil {
		return nil, err
	}
	cfields, err := s.listCustomFields(ctx, sp.Key)
	if err != nil {
		return nil, err
	}
	wfCfg, err := s.GetSpaceWorkflowConfig(ctx, sp.Key)
	if err != nil {
		return nil, err
	}
	return &models.SpaceSchema{
		Space:        *sp,
		MyRole:       myRole,
		Statuses:     statuses,
		Priorities:   priorities,
		CustomFields: cfields,
		Workflow:     wfCfg,
	}, nil
}

func (s *Store) DeleteStatus(ctx context.Context, spaceKey, statusIDOrKey string, now time.Time) (string, string, int64, []models.StatusDef, error) {
	sp, err := s.GetSpace(ctx, spaceKey)
	if err != nil {
		return "", "", 0, nil, err
	}
	allStatuses, err := s.listStatuses(ctx, sp.Key)
	if err != nil {
		return "", "", 0, nil, err
	}

	var target *models.StatusDef
	var fallback *models.StatusDef
	trimmed := strings.TrimSpace(statusIDOrKey)
	for i := range allStatuses {
		st := &allStatuses[i]
		if st.ID == trimmed || strings.EqualFold(st.Key, trimmed) {
			target = st
		}
	}
	if target == nil {
		return "", "", 0, nil, ErrNotFound
	}
	if len(allStatuses) <= 1 {
		return "", "", 0, nil, fmt.Errorf("%w: o espaço deve manter ao menos 1 coluna de status", ErrInvalidInput)
	}
	for i := range allStatuses {
		if allStatuses[i].ID != target.ID {
			fallback = &allStatuses[i]
			break
		}
	}

	nowStr := formatTimeUTC(now)
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return "", "", 0, nil, err
	}
	defer func() { _ = tx.Rollback() }()

	var res sql.Result
	if fallback.RequiresNote {
		updItemsQ := s.rebind(`
			UPDATE work_items
			SET status = ?,
			    blocked_reason = CASE WHEN blocked_reason = '' THEN ? ELSE blocked_reason END,
			    status_changed_at = ?,
			    updated_at = ?
			WHERE space_key = ? AND status = ?
		`)
		res, err = tx.ExecContext(ctx, updItemsQ, fallback.Key, "Migrado automaticamente após exclusão da coluna "+target.Label, nowStr, nowStr, sp.Key, target.Key)
	} else {
		updItemsQ := s.rebind(`UPDATE work_items SET status = ?, status_changed_at = ?, updated_at = ? WHERE space_key = ? AND status = ?`)
		res, err = tx.ExecContext(ctx, updItemsQ, fallback.Key, nowStr, nowStr, sp.Key, target.Key)
	}
	if err != nil {
		return "", "", 0, nil, err
	}
	migratedCount, _ := res.RowsAffected()

	if _, err := tx.ExecContext(ctx, s.rebind(`DELETE FROM space_statuses WHERE id = ?`), target.ID); err != nil {
		return "", "", 0, nil, err
	}
	if err := tx.Commit(); err != nil {
		return "", "", 0, nil, err
	}

	remaining, err := s.listStatuses(ctx, sp.Key)
	return target.ID, fallback.Key, migratedCount, remaining, err
}

func (s *Store) CreatePriority(ctx context.Context, spaceKey string, pr models.PriorityDef) (*models.PriorityDef, []models.PriorityDef, error) {
	sp, err := s.GetSpace(ctx, spaceKey)
	if err != nil {
		return nil, nil, err
	}
	pr.Label = strings.TrimSpace(pr.Label)
	if pr.Label == "" && pr.Key != "" {
		pr.Label = strings.TrimSpace(pr.Key)
	}
	if pr.Label == "" {
		return nil, nil, fmt.Errorf("%w: label da prioridade é obrigatório", ErrInvalidInput)
	}
	if strings.TrimSpace(pr.Key) == "" {
		pr.Key = slugifyKey(pr.Label, false)
	} else {
		pr.Key = slugifyKey(pr.Key, false)
	}
	if strings.TrimSpace(pr.Color) == "" {
		pr.Color = "#3B82F6"
	}

	var maxPos int
	_ = s.db.QueryRowContext(ctx, s.rebind(`SELECT COALESCE(MAX(position), 0) FROM space_priorities WHERE space_key = ?`), sp.Key).Scan(&maxPos)
	if pr.Position <= 0 {
		pr.Position = maxPos + 100
	}
	pr.ID = shortID("pr")

	insQ := s.rebind(`INSERT INTO space_priorities (id, space_key, key, label, color, position) VALUES (?, ?, ?, ?, ?, ?)`)
	if _, err := s.db.ExecContext(ctx, insQ, pr.ID, sp.Key, pr.Key, pr.Label, pr.Color, pr.Position); err != nil {
		return nil, nil, err
	}
	all, err := s.listPriorities(ctx, sp.Key)
	return &pr, all, err
}

func (s *Store) UpdatePriority(ctx context.Context, spaceKey, priorityID string, label, color *string, position *int) (*models.PriorityDef, []models.PriorityDef, error) {
	sp, err := s.GetSpace(ctx, spaceKey)
	if err != nil {
		return nil, nil, err
	}
	selQ := s.rebind(`SELECT id, key, label, color, position FROM space_priorities WHERE space_key = ? AND (id = ? OR LOWER(key) = LOWER(?))`)
	var cur models.PriorityDef
	trimmed := strings.TrimSpace(priorityID)
	if err := s.db.QueryRowContext(ctx, selQ, sp.Key, trimmed, trimmed).Scan(&cur.ID, &cur.Key, &cur.Label, &cur.Color, &cur.Position); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, nil, ErrNotFound
		}
		return nil, nil, err
	}
	if label != nil && strings.TrimSpace(*label) != "" {
		cur.Label = strings.TrimSpace(*label)
	}
	if color != nil && strings.TrimSpace(*color) != "" {
		cur.Color = strings.TrimSpace(*color)
	}
	if position != nil && *position > 0 {
		cur.Position = *position
	}

	updQ := s.rebind(`UPDATE space_priorities SET label = ?, color = ?, position = ? WHERE id = ?`)
	if _, err := s.db.ExecContext(ctx, updQ, cur.Label, cur.Color, cur.Position, cur.ID); err != nil {
		return nil, nil, err
	}
	all, err := s.listPriorities(ctx, sp.Key)
	return &cur, all, err
}

func (s *Store) ReorderPriorities(ctx context.Context, spaceKey string, orderedIDs []string) ([]models.PriorityDef, error) {
	sp, err := s.GetSpace(ctx, spaceKey)
	if err != nil {
		return nil, err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	updQ := s.rebind(`UPDATE space_priorities SET position = ? WHERE space_key = ? AND (id = ? OR LOWER(key) = LOWER(?))`)
	for idx, idOrKey := range orderedIDs {
		if _, err := tx.ExecContext(ctx, updQ, (idx+1)*100, sp.Key, idOrKey, idOrKey); err != nil {
			return nil, err
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return s.listPriorities(ctx, sp.Key)
}

func (s *Store) DeletePriority(ctx context.Context, spaceKey, priorityIDOrKey string, now time.Time) (string, string, int64, []models.PriorityDef, error) {
	sp, err := s.GetSpace(ctx, spaceKey)
	if err != nil {
		return "", "", 0, nil, err
	}
	allPrios, err := s.listPriorities(ctx, sp.Key)
	if err != nil {
		return "", "", 0, nil, err
	}

	var target *models.PriorityDef
	var fallback *models.PriorityDef
	trimmed := strings.TrimSpace(priorityIDOrKey)
	for i := range allPrios {
		pr := &allPrios[i]
		if pr.ID == trimmed || strings.EqualFold(pr.Key, trimmed) {
			target = pr
		}
	}
	if target == nil {
		return "", "", 0, nil, ErrNotFound
	}
	if len(allPrios) <= 1 {
		return "", "", 0, nil, fmt.Errorf("%w: o espaço deve manter ao menos 1 prioridade", ErrInvalidInput)
	}
	for i := range allPrios {
		if allPrios[i].ID != target.ID {
			fallback = &allPrios[i]
			break
		}
	}

	nowStr := formatTimeUTC(now)
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return "", "", 0, nil, err
	}
	defer func() { _ = tx.Rollback() }()

	res, err := tx.ExecContext(ctx, s.rebind(`UPDATE work_items SET priority = ?, updated_at = ? WHERE space_key = ? AND priority = ?`), fallback.Key, nowStr, sp.Key, target.Key)
	if err != nil {
		return "", "", 0, nil, err
	}
	migratedCount, _ := res.RowsAffected()

	if _, err := tx.ExecContext(ctx, s.rebind(`DELETE FROM space_priorities WHERE id = ?`), target.ID); err != nil {
		return "", "", 0, nil, err
	}
	if err := tx.Commit(); err != nil {
		return "", "", 0, nil, err
	}

	remaining, err := s.listPriorities(ctx, sp.Key)
	return target.ID, fallback.Key, migratedCount, remaining, err
}

func (s *Store) DeleteCustomField(ctx context.Context, spaceKey, fieldIDOrKey string) (string, []models.CustomFieldDef, error) {
	sp, err := s.GetSpace(ctx, spaceKey)
	if err != nil {
		return "", nil, err
	}
	trimmed := strings.TrimSpace(fieldIDOrKey)
	var cfID, cfKey string
	err = s.db.QueryRowContext(ctx, s.rebind(`SELECT id, field_key FROM custom_field_defs WHERE space_key = ? AND (id = ? OR LOWER(field_key) = LOWER(?))`), sp.Key, trimmed, trimmed).Scan(&cfID, &cfKey)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil, ErrNotFound
	}
	if err != nil {
		return "", nil, err
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return "", nil, err
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.ExecContext(ctx, s.rebind(`DELETE FROM custom_field_defs WHERE id = ?`), cfID); err != nil {
		return "", nil, err
	}

	// Clean up removed key from work_items.custom_values JSON so payloads remain tidy
	rows, err := tx.QueryContext(ctx, s.rebind(`SELECT id, custom_values FROM work_items WHERE space_key = ?`), sp.Key)
	if err == nil {
		type kvRow struct {
			id  string
			raw string
		}
		var toClean []kvRow
		for rows.Next() {
			var r kvRow
			if rows.Scan(&r.id, &r.raw) == nil && strings.Contains(r.raw, cfKey) {
				toClean = append(toClean, r)
			}
		}
		_ = rows.Close()
		for _, r := range toClean {
			m := map[string]any{}
			if json.Unmarshal([]byte(r.raw), &m) == nil {
				if _, exists := m[cfKey]; exists {
					delete(m, cfKey)
					b, _ := json.Marshal(m)
					_, _ = tx.ExecContext(ctx, s.rebind(`UPDATE work_items SET custom_values = ? WHERE id = ?`), string(b), r.id)
				}
			}
		}
	}

	if err := tx.Commit(); err != nil {
		return "", nil, err
	}
	remaining, err := s.listCustomFields(ctx, sp.Key)
	return cfID, remaining, err
}

// ============================================================================
// Idempotent V2 Migration & Backfill for Existing SQLite / Postgres Databases
// ============================================================================

func (s *Store) rebuildSQLiteWorkItemsWithoutPriorityCheck(ctx context.Context) error {
	var tableSQL sql.NullString
	err := s.db.QueryRowContext(ctx, `SELECT sql FROM sqlite_master WHERE type='table' AND name='work_items'`).Scan(&tableSQL)
	if errors.Is(err, sql.ErrNoRows) || !tableSQL.Valid {
		return nil
	}
	if err != nil {
		return err
	}
	lowerSQL := strings.ToLower(tableSQL.String)
	if !strings.Contains(lowerSQL, "priority") || !strings.Contains(lowerSQL, "low") || !strings.Contains(lowerSQL, "critical") {
		return nil
	}

	// Must disable foreign_keys OUTSIDE transaction in SQLite before dropping & renaming work_items
	if _, err := s.db.ExecContext(ctx, `PRAGMA foreign_keys=OFF;`); err != nil {
		return err
	}
	defer func() {
		_, _ = s.db.ExecContext(ctx, `PRAGMA foreign_keys=ON;`)
	}()

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	rebuildDDL := []string{
		`DROP TABLE IF EXISTS work_items_new`,
		`CREATE TABLE work_items_new (
			id TEXT PRIMARY KEY,
			space_key TEXT NOT NULL REFERENCES spaces(key) ON DELETE CASCADE,
			code TEXT NOT NULL UNIQUE,
			parent_id TEXT REFERENCES work_items(id) ON DELETE SET NULL,
			level INTEGER NOT NULL DEFAULT 0,
			item_type TEXT NOT NULL CHECK (item_type IN ('Epic', 'Task', 'Story', 'Bug', 'Sub-task')),
			title TEXT NOT NULL,
			description TEXT NOT NULL DEFAULT '',
			area TEXT NOT NULL DEFAULT 'Dados & IA',
			assignee_id TEXT REFERENCES users(id) ON DELETE SET NULL,
			status TEXT NOT NULL DEFAULT 'BACKLOG',
			priority TEXT NOT NULL DEFAULT 'medium',
			lexorank REAL NOT NULL DEFAULT 1000.0,
			start_date TEXT NOT NULL DEFAULT '',
			due_date TEXT NOT NULL DEFAULT '',
			estimated_hours REAL NOT NULL DEFAULT 0.0,
			direct_hours REAL NOT NULL DEFAULT 0.0,
			sla_target_hours REAL NOT NULL DEFAULT 24.0,
			active_business_mins INTEGER NOT NULL DEFAULT 0,
			blocked_business_mins INTEGER NOT NULL DEFAULT 0,
			status_changed_at TEXT NOT NULL,
			blocked_reason TEXT NOT NULL DEFAULT '',
			custom_values TEXT NOT NULL DEFAULT '{}',
			dependencies TEXT NOT NULL DEFAULT '[]',
			archived_at TEXT,
			created_at TEXT NOT NULL,
			updated_at TEXT NOT NULL
		)`,
		`INSERT INTO work_items_new (
			id, space_key, code, parent_id, level, item_type, title, description, area,
			assignee_id, status, priority, lexorank, start_date, due_date,
			estimated_hours, direct_hours, sla_target_hours,
			active_business_mins, blocked_business_mins, status_changed_at, blocked_reason,
			custom_values, dependencies, archived_at, created_at, updated_at
		)
		SELECT
			id, space_key, code, parent_id, level, item_type, title, description, area,
			assignee_id, status, priority, lexorank, start_date, due_date,
			estimated_hours, direct_hours, sla_target_hours,
			active_business_mins, blocked_business_mins, status_changed_at, blocked_reason,
			custom_values, dependencies, archived_at, created_at, updated_at
		FROM work_items`,
		`DROP TABLE work_items`,
		`ALTER TABLE work_items_new RENAME TO work_items`,
		`CREATE INDEX IF NOT EXISTS work_items_space_idx ON work_items(space_key, lexorank)`,
		`CREATE INDEX IF NOT EXISTS work_items_parent_idx ON work_items(parent_id)`,
		`CREATE INDEX IF NOT EXISTS work_items_assignee_idx ON work_items(assignee_id)`,
		`CREATE INDEX IF NOT EXISTS work_items_space_status_idx ON work_items(space_key, status)`,
		`CREATE INDEX IF NOT EXISTS work_items_space_priority_idx ON work_items(space_key, priority)`,
	}
	for _, stmt := range rebuildDDL {
		if _, err := tx.ExecContext(ctx, stmt); err != nil {
			return fmt.Errorf("rebuild sqlite work_items: %w", err)
		}
	}
	return tx.Commit()
}

func (s *Store) ensureV2Backfill(ctx context.Context) error {
	nowStr := formatTimeUTC(time.Now())

	// 1. Enforce Global Main Admin invariants on existing databases
	if s.driver == "postgres" {
		if _, err := s.db.ExecContext(ctx, s.rebind(`UPDATE users SET role = 'admin', active = true, updated_at = ? WHERE LOWER(email) IN ('vinicius.pinheiro@grupopermaneo.com.br', 'guilherme.pandur@grupopermaneo.com.br')`), nowStr); err != nil {
			return err
		}
	} else {
		if _, err := s.db.ExecContext(ctx, `UPDATE users SET role = 'admin', active = 1, updated_at = ? WHERE LOWER(email) IN ('vinicius.pinheiro@grupopermaneo.com.br', 'guilherme.pandur@grupopermaneo.com.br')`, nowStr); err != nil {
			return err
		}
	}
	if _, err := s.db.ExecContext(ctx, s.rebind(`UPDATE users SET role = 'manager', updated_at = ? WHERE role = 'admin' AND LOWER(email) NOT IN ('vinicius.pinheiro@grupopermaneo.com.br', 'guilherme.pandur@grupopermaneo.com.br')`), nowStr); err != nil {
		return err
	}

	// 2. Backfill space_priorities and migrate legacy 6 statuses -> 7 Default Statuses per existing Space
	spaces, err := s.ListSpaces(ctx)
	if err != nil {
		return err
	}
	defaultStatuses := models.DefaultSpaceStatuses()
	defaultPriorities := models.DefaultSpacePriorities()

	for _, sp := range spaces {
		var prioCnt int
		if err := s.db.QueryRowContext(ctx, s.rebind(`SELECT COUNT(*) FROM space_priorities WHERE space_key = ?`), sp.Key).Scan(&prioCnt); err != nil {
			return err
		}
		if prioCnt == 0 {
			insPrio := s.rebind(`INSERT INTO space_priorities (id, space_key, key, label, color, position) VALUES (?, ?, ?, ?, ?, ?)`)
			for _, pr := range defaultPriorities {
				prID := "pr_" + slugifyKey(pr.Key, false) + "_" + slugifyKey(sp.Key, false)
				if _, err := s.db.ExecContext(ctx, insPrio, prID, sp.Key, pr.Key, pr.Label, pr.Color, pr.Position); err != nil {
					return err
				}
			}
		}

		// Remap legacy 'critical' work_items to 'high' if 'critical' does not exist in space_priorities
		var critCnt int
		_ = s.db.QueryRowContext(ctx, s.rebind(`SELECT COUNT(*) FROM space_priorities WHERE space_key = ? AND LOWER(key) = 'critical'`), sp.Key).Scan(&critCnt)
		if critCnt == 0 {
			_, _ = s.db.ExecContext(ctx, s.rebind(`UPDATE work_items SET priority = 'high' WHERE space_key = ? AND priority = 'critical'`), sp.Key)
		}

		// Check if space still has legacy v1 statuses (TODO / IN_PROGRESS / VALIDATION without ANALISE / DESENVOLVIMENTO)
		curSts, err := s.listStatuses(ctx, sp.Key)
		if err != nil {
			return err
		}
		stMap := make(map[string]bool, len(curSts))
		for _, st := range curSts {
			stMap[st.Key] = true
		}
		hasLegacy := stMap["TODO"] || stMap["IN_PROGRESS"] || stMap["VALIDATION"]
		hasV2 := stMap["ANALISE"] || stMap["DESENVOLVIMENTO"]

		if len(curSts) == 0 || (hasLegacy && !hasV2) {
			tx, err := s.db.BeginTx(ctx, nil)
			if err != nil {
				return err
			}
			// Shift any custom statuses added in v1 to position >= 800 so they remain preserved after the 7 defaults
			_, _ = tx.ExecContext(ctx, s.rebind(`
				UPDATE space_statuses SET position = position + 700
				WHERE space_key = ? AND key NOT IN ('BLOCKED', 'BACKLOG', 'TODO', 'IN_PROGRESS', 'VALIDATION', 'DONE')
			`), sp.Key)

			if _, err := tx.ExecContext(ctx, s.rebind(`
				DELETE FROM space_statuses
				WHERE space_key = ? AND key IN ('BLOCKED', 'BACKLOG', 'TODO', 'IN_PROGRESS', 'VALIDATION', 'DONE')
			`), sp.Key); err != nil {
				_ = tx.Rollback()
				return err
			}

			insSt := s.rebind(`INSERT INTO space_statuses (id, space_key, key, label, color, position, sla_behavior, requires_note, wip_limit) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
			for _, st := range defaultStatuses {
				stID := "st_" + slugifyKey(st.Key, false) + "_" + slugifyKey(sp.Key, false)
				if _, err := tx.ExecContext(ctx, insSt, stID, sp.Key, st.Key, st.Label, st.Color, st.Position, st.SLABehavior, st.RequiresNote, st.WIPLimit); err != nil {
					_ = tx.Rollback()
					return err
				}
			}

			remaps := [][2]string{
				{"TODO", "ANALISE"},
				{"IN_PROGRESS", "DESENVOLVIMENTO"},
				{"VALIDATION", "HOMOLOGACAO"},
			}
			for _, pair := range remaps {
				if _, err := tx.ExecContext(ctx, s.rebind(`UPDATE work_items SET status = ? WHERE space_key = ? AND status = ?`), pair[1], sp.Key, pair[0]); err != nil {
					_ = tx.Rollback()
					return err
				}
				_, _ = tx.ExecContext(ctx, s.rebind(`UPDATE issue_activity_ledger SET from_value = ? WHERE space_key = ? AND field_name = 'status' AND from_value = ?`), pair[1], sp.Key, pair[0])
				_, _ = tx.ExecContext(ctx, s.rebind(`UPDATE issue_activity_ledger SET to_value = ? WHERE space_key = ? AND field_name = 'status' AND to_value = ?`), pair[1], sp.Key, pair[0])
			}

			if err := tx.Commit(); err != nil {
				return err
			}
		}

		// Backfill empty start_date with item creation date (YYYY-MM-DD)
		_, _ = s.db.ExecContext(ctx, s.rebind(`
			UPDATE work_items
			SET start_date = SUBSTR(CAST(created_at AS TEXT), 1, 10)
			WHERE space_key = ? AND (start_date IS NULL OR start_date = '') AND LENGTH(CAST(created_at AS TEXT)) >= 10
		`), sp.Key)
	}

	// 3. Backfill initial PDTI space_memberships if empty on an upgraded database
	var memCnt int
	if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM space_memberships`).Scan(&memCnt); err != nil {
		return err
	}
	if memCnt == 0 {
		if _, err := s.GetSpace(ctx, "PDTI"); err == nil {
			insMember := s.rebind(`INSERT INTO space_memberships (id, space_key, user_email, space_role, granted_by, created_at, updated_at) VALUES (?, 'PDTI', ?, ?, 'vinicius.pinheiro@grupopermaneo.com.br', ?, ?)`)
			initial := []struct{ id, email, role string }{
				{"sm_pdti_cb", "claudio.brum@grupopermaneo.com.br", "space_admin"},
				{"sm_pdti_la", "lucas.abraao@grupopermaneo.com.br", "editor"},
				{"sm_pdti_ls", "lucas.silva@grupopermaneo.com.br", "user"},
				{"sm_pdti_vn", "vinicius.nascimento@grupopermaneo.com.br", "user"},
				{"sm_pdti_ip", "isabela.portella@grupopermaneo.com.br", "user"},
				{"sm_pdti_yr", "yuri.nogueira@grupopermaneo.com.br", "user"},
			}
			for _, m := range initial {
				if _, err := s.db.ExecContext(ctx, insMember, m.id, m.email, m.role, nowStr, nowStr); err != nil {
					return err
				}
			}
		}
	}

	// 4. Reconcile legacy placeholder emails (yuri@... -> yuri.nogueira@..., leitura@... -> victoria.vasconcelos@...)
	// and backfill verified corporate Workspace accounts (@grupopermaneo.com.br)
	if err := s.reconcileCorporateWorkspaceUsers(ctx, nowStr); err != nil {
		return err
	}

	// 5. Ensure Organizational Areas & Multidisciplinary Groups tables and canonical seeds
	if err := s.ensureAreasAndGroups(ctx, nowStr); err != nil {
		return err
	}

	return nil
}

type WorkspaceDirectoryUser struct {
	Email    string `json:"email"`
	Name     string `json:"name"`
	Area     string `json:"area"`
	JobTitle string `json:"job_title,omitempty"`
	Active   bool   `json:"active"`
}

func (s *Store) reconcileCorporateWorkspaceUsers(ctx context.Context, nowStr string) error {
	remaps := []struct {
		oldEmail, newEmail, name, initials, area string
	}{
		{"yuri@grupopermaneo.com.br", "yuri.nogueira@grupopermaneo.com.br", "Yuri Nogueira", "YN", "Dados & IA"},
		{"leitura@grupopermaneo.com.br", "victoria.vasconcelos@grupopermaneo.com.br", "Victoria Vasconcelos", "VV", "Comercial"},
	}

	for _, r := range remaps {
		var oldCnt, newCnt int
		_ = s.db.QueryRowContext(ctx, s.rebind(`SELECT COUNT(*) FROM users WHERE LOWER(email) = ?`), r.oldEmail).Scan(&oldCnt)
		_ = s.db.QueryRowContext(ctx, s.rebind(`SELECT COUNT(*) FROM users WHERE LOWER(email) = ?`), r.newEmail).Scan(&newCnt)
		if oldCnt > 0 && newCnt == 0 {
			_, _ = s.db.ExecContext(ctx, s.rebind(`
				UPDATE users SET name = ?, email = ?, initials = ?, area = ?, updated_at = ?
				WHERE LOWER(email) = ?
			`), r.name, r.newEmail, r.initials, r.area, nowStr, r.oldEmail)
		}
		var memOld, memNew int
		_ = s.db.QueryRowContext(ctx, s.rebind(`SELECT COUNT(*) FROM space_memberships WHERE LOWER(user_email) = ?`), r.oldEmail).Scan(&memOld)
		_ = s.db.QueryRowContext(ctx, s.rebind(`SELECT COUNT(*) FROM space_memberships WHERE LOWER(user_email) = ?`), r.newEmail).Scan(&memNew)
		if memOld > 0 && memNew == 0 {
			_, _ = s.db.ExecContext(ctx, s.rebind(`
				UPDATE space_memberships SET user_email = ?, updated_at = ?
				WHERE LOWER(user_email) = ?
			`), r.newEmail, nowStr, r.oldEmail)
		} else if memOld > 0 && memNew > 0 {
			_, _ = s.db.ExecContext(ctx, s.rebind(`DELETE FROM space_memberships WHERE LOWER(user_email) = ?`), r.oldEmail)
		}
	}

	var userCount int
	if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM users`).Scan(&userCount); err != nil || userCount < 8 {
		return nil
	}

	verified := []struct {
		id, name, email, initials, area, role string
	}{
		{"usr_ls", "Lucas Pedroso da Silva", "lucas.silva@grupopermaneo.com.br", "LS", "Dados & IA", "edit"},
		{"usr_vw", "Victoria Vasconcelos", "victoria.vasconcelos@grupopermaneo.com.br", "VV", "Comercial", "viewer"},
		{"usr_land", "Larissa Andrade", "larissa.andrade@grupopermaneo.com.br", "LA", "Comercial", "viewer"},
		{"usr_lm", "Larissa Moura", "larissa.moura@grupopermaneo.com.br", "LM", "Compras", "viewer"},
		{"usr_vm", "Vinicius Mocelin", "vinicius.mocelin@grupopermaneo.com.br", "VM", "Compras", "viewer"},
		{"usr_fs", "Felipe Sousa", "felipe.sousa@grupopermaneo.com.br", "FS", "GPP", "viewer"},
		{"usr_fb", "Fernando Braga", "fernando.braga@grupopermaneo.com.br", "FB", "GPP", "viewer"},
		{"usr_ms", "Myllena Silva", "myllena.silva@grupopermaneo.com.br", "MS", "CRM", "viewer"},
		{"usr_cm", "Caroline Macedo", "caroline.macedo@grupopermaneo.com.br", "CM", "CRM", "viewer"},
		{"usr_ra", "Raquel Albergaria", "raquel.albergaria@grupopermaneo.com.br", "RA", "CRM", "viewer"},
	}

	insUser := s.rebind(`INSERT INTO users (id, name, email, initials, area, role, active, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, '', ?, ?)`)
	for _, u := range verified {
		var exists int
		_ = s.db.QueryRowContext(ctx, s.rebind(`SELECT COUNT(*) FROM users WHERE LOWER(email) = ? OR id = ?`), u.email, u.id).Scan(&exists)
		if exists == 0 {
			_, _ = s.db.ExecContext(ctx, insUser, u.id, u.name, u.email, u.initials, u.area, u.role, true, nowStr, nowStr)
		}
	}

	if _, err := s.GetSpace(ctx, "PDTI"); err == nil {
		var lsMem int
		_ = s.db.QueryRowContext(ctx, s.rebind(`SELECT COUNT(*) FROM space_memberships WHERE space_key = 'PDTI' AND LOWER(user_email) = 'lucas.silva@grupopermaneo.com.br'`)).Scan(&lsMem)
		if lsMem == 0 {
			_, _ = s.db.ExecContext(ctx, s.rebind(`
				INSERT INTO space_memberships (id, space_key, user_email, space_role, granted_by, created_at, updated_at)
				VALUES ('sm_pdti_ls', 'PDTI', 'lucas.silva@grupopermaneo.com.br', 'user', 'vinicius.pinheiro@grupopermaneo.com.br', ?, ?)
			`), nowStr, nowStr)
		}
	}

	return nil
}

func (s *Store) UpsertWorkspaceDirectoryUsers(ctx context.Context, actor *models.User, entries []WorkspaceDirectoryUser, source string, now time.Time) (int, int, error) {
	if actor == nil || !actor.IsMainAdmin {
		return 0, 0, ErrForbidden
	}
	nowStr := formatTimeUTC(now)
	created := 0
	updated := 0

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, 0, err
	}
	defer func() { _ = tx.Rollback() }()

	insUser := s.rebind(`INSERT INTO users (id, name, email, initials, area, role, active, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'viewer', ?, '', ?, ?)`)
	updUser := s.rebind(`UPDATE users SET name = ?, initials = ?, area = ?, active = ?, updated_at = ? WHERE id = ?`)

	for _, entry := range entries {
		email := models.NormalizeEmail(entry.Email)
		if email == "" || !strings.HasSuffix(email, "@grupopermaneo.com.br") {
			continue
		}
		if models.IsMainAdminEmail(email) {
			continue
		}
		name := strings.TrimSpace(entry.Name)
		if name == "" {
			name = friendlyNameFromEmail(email)
		}
		initials := computeInitials(name)
		area := strings.TrimSpace(entry.Area)
		if area == "" {
			area = "Corporativo"
		}

		var existingID, existingArea string
		err := tx.QueryRowContext(ctx, s.rebind(`SELECT id, area FROM users WHERE LOWER(email) = ?`), email).Scan(&existingID, &existingArea)
		if err == sql.ErrNoRows {
			newID := shortID("usr")
			if _, err := tx.ExecContext(ctx, insUser, newID, name, email, initials, area, entry.Active, nowStr, nowStr); err != nil {
				return 0, 0, err
			}
			created++
		} else if err == nil {
			finalArea := area
			if area == "Corporativo" && strings.TrimSpace(existingArea) != "" {
				finalArea = existingArea
			}
			finalActive := entry.Active
			var coOwnerCnt int
			_ = tx.QueryRowContext(ctx, s.rebind(`SELECT COUNT(*) FROM space_memberships WHERE LOWER(user_email) = ? AND space_role = 'space_admin'`), email).Scan(&coOwnerCnt)
			if coOwnerCnt > 0 {
				finalActive = true
			}
			if _, err := tx.ExecContext(ctx, updUser, name, initials, finalArea, finalActive, nowStr, existingID); err != nil {
				return 0, 0, err
			}
			updated++
		} else {
			return 0, 0, err
		}
	}

	details := fmt.Sprintf("Sincronização Workspace (%s): %d novos, %d atualizados", source, created, updated)
	_, _ = tx.ExecContext(ctx, s.rebind(`
		INSERT INTO rbac_audit_log (id, actor_id, actor_name, target_user_id, target_user_name, action, old_value, new_value, details, created_at)
		VALUES (?, ?, ?, ?, 'Google Workspace', 'workspace_directory_synced', '', ?, ?, ?)
	`), shortID("aud"), actor.ID, actor.Name, actor.ID, fmt.Sprintf("+%d/~%d", created, updated), details, nowStr)

	if err := tx.Commit(); err != nil {
		return 0, 0, err
	}
	return created, updated, nil
}
