package db

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	_ "github.com/jackc/pgx/v5/stdlib"
	_ "modernc.org/sqlite"

	"github.com/permaneo/permaplan-api/internal/models"
	"github.com/permaneo/permaplan-api/internal/sla"
	"github.com/permaneo/permaplan-api/migrations"
)

var (
	ErrNotFound           = errors.New("resource not found")
	ErrNoteRequired       = errors.New("nota justificativa obrigatória para este status (ex.: BLOCKED)")
	ErrAntiLockout        = errors.New("Anti-Lockout: proibido rebaixar ou desativar o último admin ativo")
	ErrMainAdminProtected = errors.New("Main Admins globais (Vinicius Pinheiro e Guilherme Pandur) possuem acesso imutável e não podem ser alterados, rebaixados, desativados ou removidos")
	ErrForbidden          = errors.New("acesso negado")
	ErrConflict           = errors.New("recurso já existente")
	ErrInvalidInput       = errors.New("parâmetros inválidos")
)

type Store struct {
	db     *sql.DB
	driver string // "sqlite" or "postgres"
}

func Open(ctx context.Context, databaseURL, sqlitePath string) (*Store, error) {
	if strings.HasPrefix(databaseURL, "postgres://") || strings.HasPrefix(databaseURL, "postgresql://") {
		conn, err := sql.Open("pgx", databaseURL)
		if err != nil {
			return nil, fmt.Errorf("open postgres: %w", err)
		}
		conn.SetMaxOpenConns(25)
		conn.SetMaxIdleConns(5)
		conn.SetConnMaxLifetime(30 * time.Minute)
		if err := conn.PingContext(ctx); err != nil {
			_ = conn.Close()
			return nil, fmt.Errorf("ping postgres: %w", err)
		}
		s := &Store{db: conn, driver: "postgres"}
		if !strings.EqualFold(strings.TrimSpace(os.Getenv("SKIP_EMBEDDED_MIGRATION")), "true") {
			if err := s.migratePostgres(ctx); err != nil {
				_ = conn.Close()
				return nil, err
			}
		}
		if !strings.EqualFold(strings.TrimSpace(os.Getenv("SEED_DEMO_DATA")), "false") {
			if err := s.SeedIfEmpty(ctx); err != nil {
				_ = conn.Close()
				return nil, err
			}
		}
		if err := s.ensureV2Backfill(ctx); err != nil {
			_ = conn.Close()
			return nil, err
		}
		_, _ = s.DeleteExpiredSessions(ctx, time.Now().UTC())
		return s, nil
	}

	if sqlitePath == "" {
		sqlitePath = "./data/permaplan.db"
	}
	var dsn string
	if sqlitePath == ":memory:" {
		dsn = "file::memory:?cache=shared&_pragma=foreign_keys(1)&_pragma=busy_timeout(5000)"
	} else {
		if err := os.MkdirAll(filepath.Dir(sqlitePath), 0o755); err != nil {
			return nil, fmt.Errorf("create sqlite dir: %w", err)
		}
		dsn = fmt.Sprintf("file:%s?_pragma=journal_mode(WAL)&_pragma=busy_timeout(5000)&_pragma=synchronous(NORMAL)&_pragma=foreign_keys(1)", filepath.ToSlash(sqlitePath))
	}

	conn, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, fmt.Errorf("open sqlite: %w", err)
	}
	// Single writer pool eliminates SQLITE_BUSY under high concurrency while keeping WAL fast
	conn.SetMaxOpenConns(1)
	conn.SetMaxIdleConns(1)

	if err := conn.PingContext(ctx); err != nil {
		_ = conn.Close()
		return nil, fmt.Errorf("ping sqlite: %w", err)
	}
	if sqlitePath != ":memory:" {
		_, _ = conn.ExecContext(ctx, "PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;")
	} else {
		_, _ = conn.ExecContext(ctx, "PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;")
	}

	s := &Store{db: conn, driver: "sqlite"}
	if err := s.migrateSQLite(ctx); err != nil {
		_ = conn.Close()
		return nil, err
	}
	if err := s.SeedIfEmpty(ctx); err != nil {
		_ = conn.Close()
		return nil, err
	}
	if err := s.ensureV2Backfill(ctx); err != nil {
		_ = conn.Close()
		return nil, err
	}
	_, _ = s.DeleteExpiredSessions(ctx, time.Now().UTC())
	return s, nil
}

func (s *Store) Close() error {
	return s.db.Close()
}

func (s *Store) Driver() string {
	return s.driver
}

// rebind converts ? placeholders to $1, $2... when running against PostgreSQL.
func (s *Store) rebind(q string) string {
	if s.driver != "postgres" {
		return q
	}
	var b strings.Builder
	b.Grow(len(q) + 16)
	argIdx := 1
	inQuote := false
	for i := 0; i < len(q); i++ {
		ch := q[i]
		if ch == '\'' {
			inQuote = !inQuote
			b.WriteByte(ch)
			continue
		}
		if ch == '?' && !inQuote {
			b.WriteByte('$')
			b.WriteString(strconv.Itoa(argIdx))
			argIdx++
			continue
		}
		b.WriteByte(ch)
	}
	return b.String()
}

func formatTimeUTC(t time.Time) string {
	return t.UTC().Format(time.RFC3339)
}

func scanTimeStr(v any) string {
	switch val := v.(type) {
	case nil:
		return ""
	case time.Time:
		return val.UTC().Format(time.RFC3339)
	case string:
		return val
	case []byte:
		return string(val)
	default:
		return fmt.Sprint(val)
	}
}

func parseTimeOrZero(raw string) time.Time {
	if raw == "" {
		return time.Time{}
	}
	for _, layout := range []string{time.RFC3339Nano, time.RFC3339, "2006-01-02 15:04:05Z07:00", "2006-01-02 15:04:05"} {
		if t, err := time.Parse(layout, raw); err == nil {
			return t
		}
	}
	return time.Time{}
}

func shortID(prefix string) string {
	u := strings.ReplaceAll(uuid.NewString(), "-", "")
	return prefix + "_" + u[:10]
}

const pbkdf2Iterations = 100000

func pbkdf2SHA256(password, salt []byte, iter, keyLen int) []byte {
	prf := func(key, data []byte) []byte {
		h := hmac.New(sha256.New, key)
		_, _ = h.Write(data)
		return h.Sum(nil)
	}
	hashLen := sha256.Size
	numBlocks := (keyLen + hashLen - 1) / hashLen
	var dk []byte
	var buf [4]byte
	for block := 1; block <= numBlocks; block++ {
		binary.BigEndian.PutUint32(buf[:], uint32(block))
		h := hmac.New(sha256.New, password)
		_, _ = h.Write(salt)
		_, _ = h.Write(buf[:])
		u := h.Sum(nil)
		t := make([]byte, len(u))
		copy(t, u)
		for i := 2; i <= iter; i++ {
			u = prf(password, u)
			for j := range t {
				t[j] ^= u[j]
			}
		}
		dk = append(dk, t...)
	}
	return dk[:keyLen]
}

// HashPassword generates a PBKDF2-HMAC-SHA256 hash with a random 16-byte salt (100,000 iterations).
func HashPassword(password string) string {
	if password == "" {
		return ""
	}
	salt := make([]byte, 16)
	_, _ = rand.Read(salt)
	dk := pbkdf2SHA256([]byte(password), salt, pbkdf2Iterations, 32)
	return fmt.Sprintf("pbkdf2_sha256$%d$%s$%s", pbkdf2Iterations, hex.EncodeToString(salt), hex.EncodeToString(dk))
}

// VerifyPassword checks password against a PBKDF2-HMAC-SHA256 hash (or legacy salted SHA-256 hash) in constant time.
func VerifyPassword(password, stored string) bool {
	if password == "" || stored == "" {
		return false
	}
	parts := strings.Split(stored, "$")
	switch parts[0] {
	case "pbkdf2_sha256":
		if len(parts) != 4 {
			return false
		}
		iter, err := strconv.Atoi(parts[1])
		if err != nil || iter < 1 || iter > 10000000 {
			return false
		}
		salt, err := hex.DecodeString(parts[2])
		if err != nil || len(salt) == 0 {
			return false
		}
		expected, err := hex.DecodeString(parts[3])
		if err != nil || len(expected) == 0 {
			return false
		}
		dk := pbkdf2SHA256([]byte(password), salt, iter, len(expected))
		return subtle.ConstantTimeCompare(dk, expected) == 1
	case "sha256":
		if len(parts) != 3 {
			return false
		}
		sum := sha256.Sum256([]byte(parts[1] + ":" + password))
		expectedHex := hex.EncodeToString(sum[:])
		return subtle.ConstantTimeCompare([]byte(expectedHex), []byte(parts[2])) == 1
	default:
		return false
	}
}

func (s *Store) migrateSQLite(ctx context.Context) error {
	ddl := `
CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    initials TEXT NOT NULL,
    area TEXT NOT NULL DEFAULT 'Dados & IA',
    role TEXT NOT NULL DEFAULT 'viewer' CHECK (role IN ('viewer', 'edit', 'manager', 'admin')),
    active INTEGER NOT NULL DEFAULT 1,
    password_hash TEXT NOT NULL DEFAULT '',
    avatar_url TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user_id_idx ON sessions(user_id);

CREATE TABLE IF NOT EXISTS rbac_audit_log (
    id TEXT PRIMARY KEY,
    actor_id TEXT NOT NULL REFERENCES users(id),
    actor_name TEXT NOT NULL,
    target_user_id TEXT NOT NULL REFERENCES users(id),
    target_user_name TEXT NOT NULL,
    action TEXT NOT NULL,
    old_value TEXT NOT NULL DEFAULT '',
    new_value TEXT NOT NULL DEFAULT '',
    details TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS rbac_audit_created_idx ON rbac_audit_log(created_at DESC);

CREATE TABLE IF NOT EXISTS spaces (
    id TEXT PRIMARY KEY,
    key TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    next_seq INTEGER NOT NULL DEFAULT 1,
    widget_order TEXT NOT NULL DEFAULT '["kpis_7d","donuts_row","sla_health","hours_allocation"]',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS space_memberships (
    id TEXT PRIMARY KEY,
    space_key TEXT NOT NULL REFERENCES spaces(key) ON DELETE CASCADE,
    user_email TEXT NOT NULL,
    space_role TEXT NOT NULL CHECK (space_role IN ('space_admin', 'editor', 'user')),
    granted_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(space_key, user_email)
);
CREATE INDEX IF NOT EXISTS space_memberships_email_idx ON space_memberships(user_email);
CREATE INDEX IF NOT EXISTS space_memberships_space_idx ON space_memberships(space_key);

CREATE TABLE IF NOT EXISTS space_statuses (
    id TEXT PRIMARY KEY,
    space_key TEXT NOT NULL REFERENCES spaces(key) ON DELETE CASCADE,
    key TEXT NOT NULL,
    label TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT '#3B82F6',
    position INTEGER NOT NULL DEFAULT 100,
    sla_behavior TEXT NOT NULL DEFAULT 'none' CHECK (sla_behavior IN ('none', 'active', 'paused', 'review', 'completed')),
    requires_note INTEGER NOT NULL DEFAULT 0,
    wip_limit INTEGER NOT NULL DEFAULT 0,
    UNIQUE(space_key, key)
);
CREATE INDEX IF NOT EXISTS space_statuses_pos_idx ON space_statuses(space_key, position);

CREATE TABLE IF NOT EXISTS space_priorities (
    id TEXT PRIMARY KEY,
    space_key TEXT NOT NULL REFERENCES spaces(key) ON DELETE CASCADE,
    key TEXT NOT NULL,
    label TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT '#3B82F6',
    position INTEGER NOT NULL DEFAULT 100,
    UNIQUE(space_key, key)
);
CREATE INDEX IF NOT EXISTS space_priorities_pos_idx ON space_priorities(space_key, position);

CREATE TABLE IF NOT EXISTS custom_field_defs (
    id TEXT PRIMARY KEY,
    space_key TEXT NOT NULL REFERENCES spaces(key) ON DELETE CASCADE,
    field_key TEXT NOT NULL,
    label TEXT NOT NULL,
    field_type TEXT NOT NULL CHECK (field_type IN ('text', 'number', 'enum', 'date', 'boolean')),
    required INTEGER NOT NULL DEFAULT 0,
    options TEXT NOT NULL DEFAULT '[]',
    position INTEGER NOT NULL DEFAULT 100,
    show_in_grid INTEGER NOT NULL DEFAULT 1,
    show_in_ticket INTEGER NOT NULL DEFAULT 1,
    UNIQUE(space_key, field_key)
);
CREATE INDEX IF NOT EXISTS custom_field_defs_pos_idx ON custom_field_defs(space_key, position);

CREATE TABLE IF NOT EXISTS work_items (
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
);
CREATE INDEX IF NOT EXISTS work_items_space_idx ON work_items(space_key, lexorank);
CREATE INDEX IF NOT EXISTS work_items_parent_idx ON work_items(parent_id);
CREATE INDEX IF NOT EXISTS work_items_assignee_idx ON work_items(assignee_id);
CREATE INDEX IF NOT EXISTS work_items_space_status_idx ON work_items(space_key, status);
CREATE INDEX IF NOT EXISTS work_items_space_priority_idx ON work_items(space_key, priority);

CREATE TABLE IF NOT EXISTS item_comments (
    id TEXT PRIMARY KEY,
    item_id TEXT NOT NULL REFERENCES work_items(id) ON DELETE CASCADE,
    author_id TEXT NOT NULL REFERENCES users(id),
    body TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS item_comments_item_idx ON item_comments(item_id, created_at);

CREATE TABLE IF NOT EXISTS issue_activity_ledger (
    id TEXT PRIMARY KEY,
    space_key TEXT NOT NULL REFERENCES spaces(key) ON DELETE CASCADE,
    item_id TEXT NOT NULL REFERENCES work_items(id) ON DELETE CASCADE,
    actor_id TEXT NOT NULL REFERENCES users(id),
    event_type TEXT NOT NULL,
    field_name TEXT NOT NULL DEFAULT '',
    from_value TEXT NOT NULL DEFAULT '',
    to_value TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    payload TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ledger_item_idx ON issue_activity_ledger(item_id, created_at);
CREATE INDEX IF NOT EXISTS ledger_space_idx ON issue_activity_ledger(space_key, created_at DESC);

CREATE TABLE IF NOT EXISTS permatrack_worklogs (
    id TEXT PRIMARY KEY,
    space_key TEXT NOT NULL REFERENCES spaces(key) ON DELETE CASCADE,
    item_id TEXT NOT NULL REFERENCES work_items(id) ON DELETE CASCADE,
    assignee_id TEXT NOT NULL REFERENCES users(id),
    work_date TEXT NOT NULL,
    active_business_mins INTEGER NOT NULL DEFAULT 0,
    blocked_business_mins INTEGER NOT NULL DEFAULT 0,
    suggested_hours REAL NOT NULL DEFAULT 0.0,
    allocated_hours REAL NOT NULL DEFAULT 0.0,
    applied_hours REAL NOT NULL DEFAULT 0.0,
    sla_status TEXT NOT NULL DEFAULT 'on_track',
    ai_justification TEXT NOT NULL DEFAULT '',
    final_justification TEXT NOT NULL DEFAULT '',
    approval_status TEXT NOT NULL DEFAULT 'draft' CHECK (approval_status IN ('draft', 'confirmed_by_user', 'approved_by_manager')),
    approved_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(item_id, assignee_id, work_date)
);
CREATE INDEX IF NOT EXISTS worklogs_space_date_idx ON permatrack_worklogs(space_key, work_date DESC);
CREATE INDEX IF NOT EXISTS worklogs_assignee_idx ON permatrack_worklogs(assignee_id, work_date DESC);
CREATE INDEX IF NOT EXISTS users_area_idx ON users(area);

CREATE TABLE IF NOT EXISTS org_areas (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    description TEXT NOT NULL DEFAULT '',
    color TEXT NOT NULL DEFAULT '#6467C1',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS org_areas_name_lower_idx ON org_areas(LOWER(name));

CREATE TABLE IF NOT EXISTS org_groups (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    slug TEXT NOT NULL UNIQUE,
    description TEXT NOT NULL DEFAULT '',
    color TEXT NOT NULL DEFAULT '#6467C1',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS org_groups_name_lower_idx ON org_groups(LOWER(name));

CREATE TABLE IF NOT EXISTS org_group_members (
    group_id TEXT NOT NULL REFERENCES org_groups(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    added_by TEXT NOT NULL DEFAULT '',
    added_at TEXT NOT NULL,
    PRIMARY KEY (group_id, user_id)
);
CREATE INDEX IF NOT EXISTS org_group_members_user_id_idx ON org_group_members(user_id);

CREATE TABLE IF NOT EXISTS work_item_attachments (
    id TEXT PRIMARY KEY,
    item_id TEXT NOT NULL REFERENCES work_items(id) ON DELETE CASCADE,
    space_key TEXT NOT NULL,
    filename TEXT NOT NULL,
    content_type TEXT NOT NULL DEFAULT 'application/octet-stream',
    size_bytes INTEGER NOT NULL DEFAULT 0,
    data BLOB NOT NULL,
    uploaded_by_id TEXT NOT NULL DEFAULT '',
    uploaded_by_name TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS work_item_attachments_item_idx ON work_item_attachments(item_id, created_at DESC);

CREATE TABLE IF NOT EXISTS space_workflow_rules (
    space_key TEXT PRIMARY KEY REFERENCES spaces(key) ON DELETE CASCADE,
    require_assignee_on_active INTEGER NOT NULL DEFAULT 0,
    require_note_on_blocked INTEGER NOT NULL DEFAULT 1,
    enforce_wip_limit INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
);
`
	if _, err := s.db.ExecContext(ctx, ddl); err != nil {
		return err
	}
	// Backfill avatar_url column on legacy SQLite databases created before avatar_url existed.
	if _, err := s.db.ExecContext(ctx, `ALTER TABLE users ADD COLUMN avatar_url TEXT NOT NULL DEFAULT ''`); err != nil {
		if !strings.Contains(strings.ToLower(err.Error()), "duplicate column name") {
			return err
		}
	}
	return s.rebuildSQLiteWorkItemsWithoutPriorityCheck(ctx)
}

func (s *Store) migratePostgres(ctx context.Context) error {
	if strings.TrimSpace(migrations.InitPostgresSQL) == "" {
		return errors.New("embedded migrations/001_init_postgres.sql is empty")
	}
	_, execErr := s.db.ExecContext(ctx, migrations.InitPostgresSQL)
	return execErr
}

// ============================================================================
// Users, Auth & RBAC Admin
// ============================================================================

func computeInitials(name string) string {
	parts := strings.Fields(strings.TrimSpace(name))
	if len(parts) == 0 {
		return "US"
	}
	if len(parts) == 1 {
		r := []rune(strings.ToUpper(parts[0]))
		if len(r) >= 2 {
			return string(r[:2])
		}
		return string(r)
	}
	first := []rune(strings.ToUpper(parts[0]))
	last := []rune(strings.ToUpper(parts[len(parts)-1]))
	return string(first[0]) + string(last[0])
}

func (s *Store) GetUserByID(ctx context.Context, id string) (*models.User, error) {
	q := s.rebind(`SELECT id, name, email, initials, area, role, active, password_hash, COALESCE(avatar_url, ''), created_at FROM users WHERE id = ?`)
	var u models.User
	var createdRaw any
	err := s.db.QueryRowContext(ctx, q, id).Scan(
		&u.ID, &u.Name, &u.Email, &u.Initials, &u.Area, &u.Role, &u.Active, &u.PasswordHash, &u.AvatarURL, &createdRaw,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	u.CreatedAt = scanTimeStr(createdRaw)
	enrichUser(&u)
	return &u, nil
}

func (s *Store) GetUserByEmail(ctx context.Context, email string) (*models.User, error) {
	q := s.rebind(`SELECT id, name, email, initials, area, role, active, password_hash, COALESCE(avatar_url, ''), created_at FROM users WHERE LOWER(email) = LOWER(?)`)
	var u models.User
	var createdRaw any
	err := s.db.QueryRowContext(ctx, q, strings.TrimSpace(email)).Scan(
		&u.ID, &u.Name, &u.Email, &u.Initials, &u.Area, &u.Role, &u.Active, &u.PasswordHash, &u.AvatarURL, &createdRaw,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	u.CreatedAt = scanTimeStr(createdRaw)
	enrichUser(&u)
	return &u, nil
}

func (s *Store) UpdateUserAvatar(ctx context.Context, userID, avatarURL string) error {
	cleanURL := strings.TrimSpace(avatarURL)
	if cleanURL == "" {
		return nil
	}
	q := s.rebind(`UPDATE users SET avatar_url = ?, updated_at = ? WHERE id = ?`)
	_, err := s.db.ExecContext(ctx, q, cleanURL, formatTimeUTC(time.Now().UTC()), userID)
	return err
}

func (s *Store) ListUsers(ctx context.Context, activeOnly bool) ([]models.User, error) {
	base := `SELECT id, name, email, initials, area, role, active, password_hash, COALESCE(avatar_url, ''), created_at FROM users`
	if activeOnly {
		if s.driver == "postgres" {
			base += ` WHERE active = true`
		} else {
			base += ` WHERE active = 1`
		}
	}
	base += ` ORDER BY CASE role WHEN 'admin' THEN 1 WHEN 'manager' THEN 2 WHEN 'edit' THEN 3 ELSE 4 END, name ASC`

	rows, err := s.db.QueryContext(ctx, base)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]models.User, 0, 12)
	for rows.Next() {
		var u models.User
		var createdRaw any
		if err := rows.Scan(&u.ID, &u.Name, &u.Email, &u.Initials, &u.Area, &u.Role, &u.Active, &u.PasswordHash, &u.AvatarURL, &createdRaw); err != nil {
			return nil, err
		}
		u.CreatedAt = scanTimeStr(createdRaw)
		enrichUser(&u)
		out = append(out, u)
	}
	return out, rows.Err()
}

func (s *Store) DeleteExpiredSessions(ctx context.Context, now time.Time) (int64, error) {
	q := s.rebind(`DELETE FROM sessions WHERE expires_at <= ?`)
	res, err := s.db.ExecContext(ctx, q, formatTimeUTC(now))
	if err != nil {
		return 0, err
	}
	n, _ := res.RowsAffected()
	return n, nil
}

func (s *Store) CreateSession(ctx context.Context, token, userID string, expiresAt time.Time) error {
	nowStr := formatTimeUTC(time.Now())
	expStr := formatTimeUTC(expiresAt)
	q := s.rebind(`INSERT INTO sessions (token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)`)
	_, err := s.db.ExecContext(ctx, q, token, userID, expStr, nowStr)
	return err
}

func (s *Store) GetUserBySession(ctx context.Context, token string, now time.Time) (*models.User, error) {
	q := s.rebind(`
		SELECT u.id, u.name, u.email, u.initials, u.area, u.role, u.active, u.password_hash, COALESCE(u.avatar_url, ''), u.created_at, s.expires_at
		FROM sessions s
		JOIN users u ON u.id = s.user_id
		WHERE s.token = ?
	`)
	var u models.User
	var createdRaw, expRaw any
	err := s.db.QueryRowContext(ctx, q, token).Scan(
		&u.ID, &u.Name, &u.Email, &u.Initials, &u.Area, &u.Role, &u.Active, &u.PasswordHash, &u.AvatarURL, &createdRaw, &expRaw,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	u.CreatedAt = scanTimeStr(createdRaw)
	enrichUser(&u)
	expTime := parseTimeOrZero(scanTimeStr(expRaw))
	if !expTime.IsZero() && now.After(expTime) {
		return nil, ErrNotFound
	}
	return &u, nil
}

func isValidRole(r string) bool {
	switch r {
	case "viewer", "edit", "manager", "admin":
		return true
	default:
		return false
	}
}

func (s *Store) CreateUser(ctx context.Context, actor *models.User, name, email, initials, area, role, password string) (*models.User, error) {
	name = strings.TrimSpace(name)
	email = models.NormalizeEmail(email)
	if name == "" || email == "" {
		return nil, fmt.Errorf("%w: nome e email são obrigatórios", ErrInvalidInput)
	}
	if models.IsMainAdminEmail(email) {
		return nil, ErrMainAdminProtected
	}
	if role == "" {
		role = "viewer"
	}
	if !isValidRole(role) {
		return nil, fmt.Errorf("%w: papel inválido (%s)", ErrInvalidInput, role)
	}
	if role == "admin" && !models.IsMainAdminEmail(email) {
		return nil, fmt.Errorf("%w: somente Vinicius Pinheiro e Guilherme Pandur possuem papel global admin", ErrMainAdminProtected)
	}
	if initials == "" {
		initials = computeInitials(name)
	}
	if area == "" {
		area = "Dados & IA"
	}
	nowStr := formatTimeUTC(time.Now())
	uid := shortID("usr")
	pwHash := HashPassword(password)

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	insQ := s.rebind(`INSERT INTO users (id, name, email, initials, area, role, active, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
	if _, err := tx.ExecContext(ctx, insQ, uid, name, email, initials, area, role, true, pwHash, nowStr, nowStr); err != nil {
		return nil, err
	}

	audQ := s.rebind(`INSERT INTO rbac_audit_log (id, actor_id, actor_name, target_user_id, target_user_name, action, old_value, new_value, details, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
	if _, err := tx.ExecContext(ctx, audQ, shortID("aud"), actor.ID, actor.Name, uid, name, "user_created", "", role, fmt.Sprintf("Colaborador %s adicionado em %s", name, area), nowStr); err != nil {
		return nil, err
	}

	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return s.GetUserByID(ctx, uid)
}

func (s *Store) UpdateUserAdmin(ctx context.Context, actor *models.User, targetID string, role *string, active *bool, area *string, name *string) (*models.User, error) {
	if targetID == "usr_vp" || targetID == "usr_gp" || models.IsMainAdminEmail(targetID) {
		return nil, ErrMainAdminProtected
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	selQ := s.rebind(`SELECT id, name, email, initials, area, role, active, created_at FROM users WHERE id = ?`)
	var cur models.User
	var createdRaw any
	if err := tx.QueryRowContext(ctx, selQ, targetID).Scan(&cur.ID, &cur.Name, &cur.Email, &cur.Initials, &cur.Area, &cur.Role, &cur.Active, &createdRaw); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, err
	}
	cur.CreatedAt = scanTimeStr(createdRaw)
	if models.IsMainAdminEmail(cur.Email) {
		return nil, ErrMainAdminProtected
	}

	newRole := cur.Role
	if role != nil && *role != "" {
		if !isValidRole(*role) {
			return nil, fmt.Errorf("%w: papel RBAC inválido (%s)", ErrInvalidInput, *role)
		}
		if *role == "admin" && !models.IsMainAdminEmail(cur.Email) {
			return nil, fmt.Errorf("%w: somente Vinicius Pinheiro e Guilherme Pandur possuem papel global admin", ErrMainAdminProtected)
		}
		newRole = *role
	}
	newActive := cur.Active
	if active != nil {
		newActive = *active
	}
	newArea := cur.Area
	if area != nil && strings.TrimSpace(*area) != "" {
		newArea = strings.TrimSpace(*area)
	}
	newName := cur.Name
	newInitials := cur.Initials
	if name != nil && strings.TrimSpace(*name) != "" {
		newName = strings.TrimSpace(*name)
		newInitials = computeInitials(newName)
	}

	// Anti-Lockout Check: prohibit demoting or deactivating the last active admin
	if cur.Role == "admin" && cur.Active && (newRole != "admin" || !newActive) {
		var countQ string
		if s.driver == "postgres" {
			countQ = s.rebind(`SELECT COUNT(*) FROM users WHERE role = 'admin' AND active = true AND id <> ?`)
		} else {
			countQ = s.rebind(`SELECT COUNT(*) FROM users WHERE role = 'admin' AND active = 1 AND id <> ?`)
		}
		var otherAdmins int
		if err := tx.QueryRowContext(ctx, countQ, cur.ID).Scan(&otherAdmins); err != nil {
			return nil, err
		}
		if otherAdmins == 0 {
			return nil, ErrAntiLockout
		}
	}

	nowStr := formatTimeUTC(time.Now())
	updQ := s.rebind(`UPDATE users SET name = ?, initials = ?, area = ?, role = ?, active = ?, updated_at = ? WHERE id = ?`)
	if _, err := tx.ExecContext(ctx, updQ, newName, newInitials, newArea, newRole, newActive, nowStr, cur.ID); err != nil {
		return nil, err
	}

	audQ := s.rebind(`INSERT INTO rbac_audit_log (id, actor_id, actor_name, target_user_id, target_user_name, action, old_value, new_value, details, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
	if newRole != cur.Role {
		if _, err := tx.ExecContext(ctx, audQ, shortID("aud"), actor.ID, actor.Name, cur.ID, newName, "role_changed", cur.Role, newRole, fmt.Sprintf("Papel alterado de %s para %s", cur.Role, newRole), nowStr); err != nil {
			return nil, err
		}
	}
	if newActive != cur.Active {
		action := "user_activated"
		if !newActive {
			action = "user_deactivated"
		}
		if _, err := tx.ExecContext(ctx, audQ, shortID("aud"), actor.ID, actor.Name, cur.ID, newName, action, strconv.FormatBool(cur.Active), strconv.FormatBool(newActive), "Alteração de status ativo no diretório", nowStr); err != nil {
			return nil, err
		}
	}

	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return s.GetUserByID(ctx, cur.ID)
}

func (s *Store) ListAuditLog(ctx context.Context, limit int) ([]models.AuditEntry, error) {
	if limit <= 0 {
		limit = 50
	}
	q := s.rebind(`SELECT id, actor_id, actor_name, target_user_id, target_user_name, action, old_value, new_value, details, created_at FROM rbac_audit_log ORDER BY created_at DESC LIMIT ?`)
	rows, err := s.db.QueryContext(ctx, q, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]models.AuditEntry, 0, 16)
	for rows.Next() {
		var a models.AuditEntry
		var createdRaw any
		if err := rows.Scan(&a.ID, &a.ActorID, &a.ActorName, &a.TargetUserID, &a.TargetUserName, &a.Action, &a.OldValue, &a.NewValue, &a.Details, &createdRaw); err != nil {
			return nil, err
		}
		a.CreatedAt = scanTimeStr(createdRaw)
		out = append(out, a)
	}
	return out, rows.Err()
}

// ============================================================================
// Spaces & No-Code Schema (Statuses & Custom Fields)
// ============================================================================

func (s *Store) ListSpaces(ctx context.Context) ([]models.Space, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT id, key, name, description, next_seq, widget_order FROM spaces ORDER BY key ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]models.Space, 0, 4)
	for rows.Next() {
		var sp models.Space
		var woRaw string
		if err := rows.Scan(&sp.ID, &sp.Key, &sp.Name, &sp.Description, &sp.NextSeq, &woRaw); err != nil {
			return nil, err
		}
		sp.CoOwners = []string{}
		_ = json.Unmarshal([]byte(woRaw), &sp.WidgetOrder)
		if len(sp.WidgetOrder) == 0 {
			sp.WidgetOrder = []string{"kpis_7d", "donuts_row", "sla_health", "hours_allocation"}
		}
		out = append(out, sp)
	}
	return out, rows.Err()
}

func (s *Store) GetSpace(ctx context.Context, spaceKey string) (*models.Space, error) {
	q := s.rebind(`SELECT id, key, name, description, next_seq, widget_order FROM spaces WHERE UPPER(key) = UPPER(?)`)
	var sp models.Space
	var woRaw string
	err := s.db.QueryRowContext(ctx, q, strings.TrimSpace(spaceKey)).Scan(&sp.ID, &sp.Key, &sp.Name, &sp.Description, &sp.NextSeq, &woRaw)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	sp.CoOwners = []string{}
	_ = json.Unmarshal([]byte(woRaw), &sp.WidgetOrder)
	if len(sp.WidgetOrder) == 0 {
		sp.WidgetOrder = []string{"kpis_7d", "donuts_row", "sla_health", "hours_allocation"}
	}
	return &sp, nil
}

func (s *Store) listStatuses(ctx context.Context, spaceKey string) ([]models.StatusDef, error) {
	q := s.rebind(`SELECT id, key, label, color, position, sla_behavior, requires_note, wip_limit FROM space_statuses WHERE space_key = ? ORDER BY position ASC, id ASC`)
	rows, err := s.db.QueryContext(ctx, q, spaceKey)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]models.StatusDef, 0, 8)
	for rows.Next() {
		var st models.StatusDef
		if err := rows.Scan(&st.ID, &st.Key, &st.Label, &st.Color, &st.Position, &st.SLABehavior, &st.RequiresNote, &st.WIPLimit); err != nil {
			return nil, err
		}
		out = append(out, st)
	}
	return out, rows.Err()
}

func (s *Store) listCustomFields(ctx context.Context, spaceKey string) ([]models.CustomFieldDef, error) {
	q := s.rebind(`SELECT id, field_key, label, field_type, required, options, position, show_in_grid, show_in_ticket FROM custom_field_defs WHERE space_key = ? ORDER BY position ASC, id ASC`)
	rows, err := s.db.QueryContext(ctx, q, spaceKey)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]models.CustomFieldDef, 0, 8)
	for rows.Next() {
		var cf models.CustomFieldDef
		var optRaw string
		if err := rows.Scan(&cf.ID, &cf.FieldKey, &cf.Label, &cf.FieldType, &cf.Required, &optRaw, &cf.Position, &cf.ShowInGrid, &cf.ShowInTicket); err != nil {
			return nil, err
		}
		cf.Options = []string{}
		_ = json.Unmarshal([]byte(optRaw), &cf.Options)
		if cf.Options == nil {
			cf.Options = []string{}
		}
		out = append(out, cf)
	}
	return out, rows.Err()
}

func (s *Store) GetSpaceSchema(ctx context.Context, spaceKey string) (*models.SpaceSchema, error) {
	return s.GetSpaceSchemaForRole(ctx, spaceKey, "")
}

var nonAlphaNumRe = regexp.MustCompile(`[^a-zA-Z0-9]+`)

func slugifyKey(raw string, upper bool) string {
	cleaned := strings.Trim(nonAlphaNumRe.ReplaceAllString(strings.TrimSpace(raw), "_"), "_")
	if cleaned == "" {
		cleaned = "field_" + uuid.NewString()[:4]
	}
	if upper {
		return strings.ToUpper(cleaned)
	}
	return strings.ToLower(cleaned)
}

func isValidSLABehavior(b string) bool {
	switch b {
	case "none", "active", "paused", "review", "completed":
		return true
	default:
		return false
	}
}

func (s *Store) CreateStatus(ctx context.Context, spaceKey string, st models.StatusDef) (*models.StatusDef, []models.StatusDef, error) {
	sp, err := s.GetSpace(ctx, spaceKey)
	if err != nil {
		return nil, nil, err
	}
	st.Label = strings.TrimSpace(st.Label)
	if st.Label == "" && st.Key != "" {
		st.Label = st.Key
	}
	if st.Label == "" {
		return nil, nil, fmt.Errorf("%w: label da coluna é obrigatório", ErrInvalidInput)
	}
	if strings.TrimSpace(st.Key) == "" {
		st.Key = slugifyKey(st.Label, true)
	} else {
		st.Key = slugifyKey(st.Key, true)
	}
	if st.Color == "" {
		st.Color = "#5b9bd5"
	}
	if st.SLABehavior == "" {
		st.SLABehavior = "active"
	}
	if !isValidSLABehavior(st.SLABehavior) {
		return nil, nil, fmt.Errorf("%w: sla_behavior inválido (%s)", ErrInvalidInput, st.SLABehavior)
	}

	var maxPos int
	posQ := s.rebind(`SELECT COALESCE(MAX(position), 0) FROM space_statuses WHERE space_key = ?`)
	_ = s.db.QueryRowContext(ctx, posQ, sp.Key).Scan(&maxPos)
	if st.Position <= 0 {
		st.Position = maxPos + 100
	}
	st.ID = shortID("st")

	insQ := s.rebind(`INSERT INTO space_statuses (id, space_key, key, label, color, position, sla_behavior, requires_note, wip_limit) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
	if _, err := s.db.ExecContext(ctx, insQ, st.ID, sp.Key, st.Key, st.Label, st.Color, st.Position, st.SLABehavior, st.RequiresNote, st.WIPLimit); err != nil {
		return nil, nil, err
	}
	all, err := s.listStatuses(ctx, sp.Key)
	return &st, all, err
}

func (s *Store) UpdateStatus(ctx context.Context, spaceKey, statusID string, label, color, slaBehavior *string, requiresNote *bool, wipLimit *int) (*models.StatusDef, []models.StatusDef, error) {
	sp, err := s.GetSpace(ctx, spaceKey)
	if err != nil {
		return nil, nil, err
	}
	selQ := s.rebind(`SELECT id, key, label, color, position, sla_behavior, requires_note, wip_limit FROM space_statuses WHERE space_key = ? AND (id = ? OR key = ?)`)
	var cur models.StatusDef
	if err := s.db.QueryRowContext(ctx, selQ, sp.Key, statusID, statusID).Scan(&cur.ID, &cur.Key, &cur.Label, &cur.Color, &cur.Position, &cur.SLABehavior, &cur.RequiresNote, &cur.WIPLimit); err != nil {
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
	if slaBehavior != nil && *slaBehavior != "" {
		if !isValidSLABehavior(*slaBehavior) {
			return nil, nil, fmt.Errorf("%w: sla_behavior inválido", ErrInvalidInput)
		}
		cur.SLABehavior = *slaBehavior
	}
	if requiresNote != nil {
		cur.RequiresNote = *requiresNote
	}
	if wipLimit != nil {
		cur.WIPLimit = *wipLimit
	}

	updQ := s.rebind(`UPDATE space_statuses SET label = ?, color = ?, sla_behavior = ?, requires_note = ?, wip_limit = ? WHERE id = ?`)
	if _, err := s.db.ExecContext(ctx, updQ, cur.Label, cur.Color, cur.SLABehavior, cur.RequiresNote, cur.WIPLimit, cur.ID); err != nil {
		return nil, nil, err
	}
	all, err := s.listStatuses(ctx, sp.Key)
	return &cur, all, err
}

func (s *Store) ReorderStatuses(ctx context.Context, spaceKey string, orderedIDs []string) ([]models.StatusDef, error) {
	sp, err := s.GetSpace(ctx, spaceKey)
	if err != nil {
		return nil, err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	updQ := s.rebind(`UPDATE space_statuses SET position = ? WHERE space_key = ? AND (id = ? OR key = ?)`)
	for idx, idOrKey := range orderedIDs {
		if _, err := tx.ExecContext(ctx, updQ, (idx+1)*100, sp.Key, idOrKey, idOrKey); err != nil {
			return nil, err
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return s.listStatuses(ctx, sp.Key)
}

func (s *Store) CreateCustomField(ctx context.Context, spaceKey string, cf models.CustomFieldDef) (*models.CustomFieldDef, []models.CustomFieldDef, error) {
	sp, err := s.GetSpace(ctx, spaceKey)
	if err != nil {
		return nil, nil, err
	}
	cf.Label = strings.TrimSpace(cf.Label)
	if cf.Label == "" && cf.FieldKey != "" {
		cf.Label = cf.FieldKey
	}
	if cf.Label == "" {
		return nil, nil, fmt.Errorf("%w: label do campo customizado é obrigatório", ErrInvalidInput)
	}
	if strings.TrimSpace(cf.FieldKey) == "" {
		cf.FieldKey = slugifyKey(cf.Label, false)
	} else {
		cf.FieldKey = slugifyKey(cf.FieldKey, false)
	}
	if cf.FieldType == "" {
		cf.FieldType = "text"
	}
	switch cf.FieldType {
	case "text", "number", "enum", "date", "boolean":
	default:
		return nil, nil, fmt.Errorf("%w: field_type inválido (%s)", ErrInvalidInput, cf.FieldType)
	}
	if cf.Options == nil {
		cf.Options = []string{}
	}

	var maxPos int
	posQ := s.rebind(`SELECT COALESCE(MAX(position), 0) FROM custom_field_defs WHERE space_key = ?`)
	_ = s.db.QueryRowContext(ctx, posQ, sp.Key).Scan(&maxPos)
	if cf.Position <= 0 {
		cf.Position = maxPos + 100
	}
	cf.ID = shortID("cf")
	optJSON, _ := json.Marshal(cf.Options)

	insQ := s.rebind(`INSERT INTO custom_field_defs (id, space_key, field_key, label, field_type, required, options, position, show_in_grid, show_in_ticket) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
	if _, err := s.db.ExecContext(ctx, insQ, cf.ID, sp.Key, cf.FieldKey, cf.Label, cf.FieldType, cf.Required, string(optJSON), cf.Position, cf.ShowInGrid, cf.ShowInTicket); err != nil {
		return nil, nil, err
	}
	all, err := s.listCustomFields(ctx, sp.Key)
	return &cf, all, err
}

func (s *Store) ReorderCustomFields(ctx context.Context, spaceKey string, orderedIDs []string) ([]models.CustomFieldDef, error) {
	sp, err := s.GetSpace(ctx, spaceKey)
	if err != nil {
		return nil, err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	updQ := s.rebind(`UPDATE custom_field_defs SET position = ? WHERE space_key = ? AND (id = ? OR field_key = ?)`)
	for idx, idOrKey := range orderedIDs {
		if _, err := tx.ExecContext(ctx, updQ, (idx+1)*100, sp.Key, idOrKey, idOrKey); err != nil {
			return nil, err
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return s.listCustomFields(ctx, sp.Key)
}

func (s *Store) UpdateOverviewLayout(ctx context.Context, spaceKey string, widgetOrder []string) ([]string, error) {
	sp, err := s.GetSpace(ctx, spaceKey)
	if err != nil {
		return nil, err
	}
	if len(widgetOrder) == 0 {
		return nil, fmt.Errorf("%w: widget_order não pode ser vazio", ErrInvalidInput)
	}
	woJSON, _ := json.Marshal(widgetOrder)
	updQ := s.rebind(`UPDATE spaces SET widget_order = ? WHERE key = ?`)
	if _, err := s.db.ExecContext(ctx, updQ, string(woJSON), sp.Key); err != nil {
		return nil, err
	}
	return widgetOrder, nil
}

// ============================================================================
// Work Items, Tree Roll-Up, Comments & Ledger
// ============================================================================

func (s *Store) loadSpaceBehaviors(ctx context.Context, spaceKey string) (map[string]models.StatusDef, map[string]string, error) {
	sts, err := s.listStatuses(ctx, spaceKey)
	if err != nil {
		return nil, nil, err
	}
	defs := make(map[string]models.StatusDef, len(sts))
	behaviors := make(map[string]string, len(sts))
	for _, st := range sts {
		defs[st.Key] = st
		behaviors[st.Key] = st.SLABehavior
	}
	return defs, behaviors, nil
}

func (s *Store) loadRawSpaceItems(ctx context.Context, spaceKey string, behaviors map[string]string, now time.Time) ([]*models.WorkItem, error) {
	q := s.rebind(`
		SELECT
			w.id, w.space_key, w.code, w.parent_id, w.level, w.item_type,
			w.title, w.description, w.area, COALESCE(w.assignee_id, ''),
			COALESCE(u.name, ''), COALESCE(u.initials, ''),
			w.status, w.priority, w.lexorank, w.start_date, w.due_date,
			w.estimated_hours, w.direct_hours, w.sla_target_hours,
			w.active_business_mins, w.blocked_business_mins, w.status_changed_at,
			w.blocked_reason, w.custom_values, w.dependencies,
			w.created_at, w.updated_at
		FROM work_items w
		LEFT JOIN users u ON u.id = w.assignee_id
		WHERE w.space_key = ? AND w.archived_at IS NULL
		ORDER BY w.lexorank ASC, w.code ASC
	`)
	rows, err := s.db.QueryContext(ctx, q, spaceKey)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]*models.WorkItem, 0, 48)
	for rows.Next() {
		var it models.WorkItem
		var parentNull sql.NullString
		var statusChangedRaw, createdRaw, updatedRaw any
		var customRaw, depsRaw string

		if err := rows.Scan(
			&it.ID, &it.SpaceKey, &it.Code, &parentNull, &it.Level, &it.ItemType,
			&it.Title, &it.Description, &it.Area, &it.AssigneeID,
			&it.AssigneeName, &it.AssigneeInitials,
			&it.Status, &it.Priority, &it.Lexorank, &it.StartDate, &it.DueDate,
			&it.EstimatedHours, &it.DirectHours, &it.SLATargetHours,
			&it.ActiveBusinessMins, &it.BlockedBusinessMins, &statusChangedRaw,
			&it.BlockedReason, &customRaw, &depsRaw,
			&createdRaw, &updatedRaw,
		); err != nil {
			return nil, err
		}
		if parentNull.Valid && parentNull.String != "" {
			pid := parentNull.String
			it.ParentID = &pid
		}
		it.StatusChangedAt = scanTimeStr(statusChangedRaw)
		it.CreatedAt = scanTimeStr(createdRaw)
		it.UpdatedAt = scanTimeStr(updatedRaw)

		it.CustomValues = map[string]any{}
		_ = json.Unmarshal([]byte(customRaw), &it.CustomValues)
		if it.CustomValues == nil {
			it.CustomValues = map[string]any{}
		}
		it.Dependencies = []string{}
		_ = json.Unmarshal([]byte(depsRaw), &it.Dependencies)
		if it.Dependencies == nil {
			it.Dependencies = []string{}
		}

		// Live tick for current open status span since last status transition
		changedAt := parseTimeOrZero(it.StatusChangedAt)
		if !changedAt.IsZero() && now.After(changedAt) {
			delta := sla.BusinessMinutesBetween(changedAt, now)
			switch behaviors[it.Status] {
			case "active", "review":
				it.ActiveBusinessMins += delta
			case "paused":
				it.BlockedBusinessMins += delta
			}
		}

		out = append(out, &it)
	}
	return out, rows.Err()
}

func matchesItemFilter(it *models.WorkItem, search, assigneeID, status, area string) bool {
	if assigneeID != "" && it.AssigneeID != assigneeID {
		return false
	}
	if status != "" && !strings.EqualFold(it.Status, status) {
		return false
	}
	if area != "" && !strings.EqualFold(it.Area, area) {
		return false
	}
	if search != "" {
		needle := strings.ToLower(search)
		hay := strings.ToLower(it.Code + " " + it.Title + " " + it.Description + " " + it.AssigneeName + " " + it.Area)
		if !strings.Contains(hay, needle) {
			return false
		}
	}
	return true
}

func filterTreeNodes(nodes []*models.WorkItem, keepIDs map[string]bool) []*models.WorkItem {
	out := make([]*models.WorkItem, 0)
	for _, n := range nodes {
		filteredChildren := filterTreeNodes(n.Children, keepIDs)
		if keepIDs[n.ID] || len(filteredChildren) > 0 {
			cp := *n
			cp.Children = filteredChildren
			out = append(out, &cp)
		}
	}
	return out
}

func (s *Store) ListSpaceItems(ctx context.Context, spaceKey, search, assigneeID, status, area string, now time.Time) ([]*models.WorkItem, []*models.WorkItem, int, float64, error) {
	sp, err := s.GetSpace(ctx, spaceKey)
	if err != nil {
		return nil, nil, 0, 0, err
	}
	_, behaviors, err := s.loadSpaceBehaviors(ctx, sp.Key)
	if err != nil {
		return nil, nil, 0, 0, err
	}
	raw, err := s.loadRawSpaceItems(ctx, sp.Key, behaviors, now)
	if err != nil {
		return nil, nil, 0, 0, err
	}

	refDate := now.In(sla.BRTLocation()).Format("2006-01-02")
	flatAll, treeAll, totalRollup := sla.BuildTreeAndRollup(raw, behaviors, refDate)

	search = strings.TrimSpace(search)
	assigneeID = strings.TrimSpace(assigneeID)
	status = strings.TrimSpace(status)
	area = strings.TrimSpace(area)

	if search == "" && assigneeID == "" && status == "" && area == "" {
		return flatAll, treeAll, len(flatAll), totalRollup, nil
	}

	matchedIDs := make(map[string]bool)
	filteredFlat := make([]*models.WorkItem, 0)
	for _, it := range flatAll {
		if matchesItemFilter(it, search, assigneeID, status, area) {
			matchedIDs[it.ID] = true
			filteredFlat = append(filteredFlat, it)
		}
	}
	filteredTree := filterTreeNodes(treeAll, matchedIDs)

	// Calculate non-double-counted rollup across filtered tree roots
	filteredRollup := 0.0
	for _, r := range filteredTree {
		filteredRollup += r.AllocatedHours
	}
	return filteredFlat, filteredTree, len(filteredFlat), sla.Round1(filteredRollup), nil
}

// ResolveSpaceForItem resolves an item ID or code (e.g., PDTI-242) to (realID, spaceKey).
func (s *Store) ResolveSpaceForItem(ctx context.Context, itemIDOrCode string) (string, string, error) {
	return s.resolveSpaceForItem(ctx, itemIDOrCode)
}

func (s *Store) resolveSpaceForItem(ctx context.Context, itemIDOrCode string) (string, string, error) {
	q := s.rebind(`SELECT id, space_key FROM work_items WHERE (id = ? OR UPPER(code) = UPPER(?)) AND archived_at IS NULL`)
	var id, spaceKey string
	err := s.db.QueryRowContext(ctx, q, itemIDOrCode, itemIDOrCode).Scan(&id, &spaceKey)
	if errors.Is(err, sql.ErrNoRows) {
		return "", "", ErrNotFound
	}
	return id, spaceKey, err
}

func (s *Store) listItemComments(ctx context.Context, itemID string) ([]models.Comment, error) {
	q := s.rebind(`
		SELECT c.id, c.item_id, c.author_id, u.name, u.initials, c.body, c.created_at
		FROM item_comments c
		JOIN users u ON u.id = c.author_id
		WHERE c.item_id = ?
		ORDER BY c.created_at ASC
	`)
	rows, err := s.db.QueryContext(ctx, q, itemID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]models.Comment, 0, 8)
	for rows.Next() {
		var cm models.Comment
		var createdRaw any
		if err := rows.Scan(&cm.ID, &cm.ItemID, &cm.AuthorID, &cm.AuthorName, &cm.AuthorInitials, &cm.Body, &createdRaw); err != nil {
			return nil, err
		}
		cm.CreatedAt = scanTimeStr(createdRaw)
		out = append(out, cm)
	}
	return out, rows.Err()
}

func (s *Store) AppendLedgerEvent(ctx context.Context, spaceKey, itemID, actorID, eventType, fieldName, fromValue, toValue, note string, payload map[string]any, now time.Time) (string, error) {
	if payload == nil {
		payload = map[string]any{}
	}
	payloadBytes, err := json.Marshal(payload)
	if err != nil {
		payloadBytes = []byte("{}")
	}
	ledID := shortID("led")
	nowStr := formatTimeUTC(now)
	q := s.rebind(`
		INSERT INTO issue_activity_ledger (id, space_key, item_id, actor_id, event_type, field_name, from_value, to_value, note, payload, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`)
	if _, err := s.db.ExecContext(ctx, q, ledID, strings.ToUpper(strings.TrimSpace(spaceKey)), itemID, actorID, eventType, fieldName, fromValue, toValue, note, string(payloadBytes), nowStr); err != nil {
		return "", err
	}
	return ledID, nil
}

func (s *Store) listItemLedger(ctx context.Context, itemID string) ([]models.LedgerEvent, error) {
	q := s.rebind(`
		SELECT l.id, l.space_key, l.item_id, l.actor_id, u.name, u.initials,
		       l.event_type, l.field_name, l.from_value, l.to_value, l.note, l.payload, l.created_at
		FROM issue_activity_ledger l
		JOIN users u ON u.id = l.actor_id
		WHERE l.item_id = ?
		ORDER BY l.created_at DESC
	`)
	rows, err := s.db.QueryContext(ctx, q, itemID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]models.LedgerEvent, 0, 16)
	for rows.Next() {
		var ev models.LedgerEvent
		var payloadRaw string
		var createdRaw any
		if err := rows.Scan(
			&ev.ID, &ev.SpaceKey, &ev.ItemID, &ev.ActorID, &ev.ActorName, &ev.ActorInitials,
			&ev.EventType, &ev.FieldName, &ev.FromValue, &ev.ToValue, &ev.Note, &payloadRaw, &createdRaw,
		); err != nil {
			return nil, err
		}
		ev.CreatedAt = scanTimeStr(createdRaw)
		_ = json.Unmarshal([]byte(payloadRaw), &ev.Payload)
		out = append(out, ev)
	}
	return out, rows.Err()
}

func (s *Store) GetItemDetail(ctx context.Context, itemIDOrCode string, now time.Time) (*models.WorkItem, []models.Comment, []models.LedgerEvent, []*models.WorkItem, error) {
	realID, spaceKey, err := s.resolveSpaceForItem(ctx, itemIDOrCode)
	if err != nil {
		return nil, nil, nil, nil, err
	}
	_, behaviors, err := s.loadSpaceBehaviors(ctx, spaceKey)
	if err != nil {
		return nil, nil, nil, nil, err
	}

	q := s.rebind(`
		SELECT
			w.id, w.space_key, w.code, w.parent_id, w.level, w.item_type,
			w.title, w.description, w.area, COALESCE(w.assignee_id, ''),
			COALESCE(u.name, ''), COALESCE(u.initials, ''),
			w.status, w.priority, w.lexorank, w.start_date, w.due_date,
			w.estimated_hours, w.direct_hours, w.sla_target_hours,
			w.active_business_mins, w.blocked_business_mins, w.status_changed_at,
			w.blocked_reason, w.custom_values, w.dependencies,
			w.created_at, w.updated_at
		FROM work_items w
		LEFT JOIN users u ON u.id = w.assignee_id
		WHERE w.space_key = ? AND w.archived_at IS NULL
		  AND (
			w.id = ?
			OR w.parent_id = ?
			OR w.parent_id IN (SELECT id FROM work_items WHERE parent_id = ? AND archived_at IS NULL)
		  )
		ORDER BY w.lexorank ASC, w.code ASC
	`)
	rows, err := s.db.QueryContext(ctx, q, spaceKey, realID, realID, realID)
	if err != nil {
		return nil, nil, nil, nil, err
	}
	defer rows.Close()

	rawItems := make([]*models.WorkItem, 0, 8)
	origLevels := make(map[string]int, 8)
	for rows.Next() {
		var it models.WorkItem
		var parentNull sql.NullString
		var statusChangedRaw, createdRaw, updatedRaw any
		var customRaw, depsRaw string

		if err := rows.Scan(
			&it.ID, &it.SpaceKey, &it.Code, &parentNull, &it.Level, &it.ItemType,
			&it.Title, &it.Description, &it.Area, &it.AssigneeID,
			&it.AssigneeName, &it.AssigneeInitials,
			&it.Status, &it.Priority, &it.Lexorank, &it.StartDate, &it.DueDate,
			&it.EstimatedHours, &it.DirectHours, &it.SLATargetHours,
			&it.ActiveBusinessMins, &it.BlockedBusinessMins, &statusChangedRaw,
			&it.BlockedReason, &customRaw, &depsRaw,
			&createdRaw, &updatedRaw,
		); err != nil {
			return nil, nil, nil, nil, err
		}
		if parentNull.Valid && parentNull.String != "" {
			pid := parentNull.String
			it.ParentID = &pid
		}
		it.StatusChangedAt = scanTimeStr(statusChangedRaw)
		it.CreatedAt = scanTimeStr(createdRaw)
		it.UpdatedAt = scanTimeStr(updatedRaw)

		it.CustomValues = map[string]any{}
		_ = json.Unmarshal([]byte(customRaw), &it.CustomValues)
		if it.CustomValues == nil {
			it.CustomValues = map[string]any{}
		}
		it.Dependencies = []string{}
		_ = json.Unmarshal([]byte(depsRaw), &it.Dependencies)
		if it.Dependencies == nil {
			it.Dependencies = []string{}
		}

		changedAt := parseTimeOrZero(it.StatusChangedAt)
		if !changedAt.IsZero() && now.After(changedAt) {
			delta := sla.BusinessMinutesBetween(changedAt, now)
			switch behaviors[it.Status] {
			case "active", "review":
				it.ActiveBusinessMins += delta
			case "paused":
				it.BlockedBusinessMins += delta
			}
		}

		origLevels[it.ID] = it.Level
		rawItems = append(rawItems, &it)
	}
	if err := rows.Err(); err != nil {
		return nil, nil, nil, nil, err
	}

	refDate := now.In(sla.BRTLocation()).Format("2006-01-02")
	_, tree, _ := sla.BuildTreeAndRollup(rawItems, behaviors, refDate)
	var found *models.WorkItem
	var searchDFS func(nodes []*models.WorkItem)
	searchDFS = func(nodes []*models.WorkItem) {
		for _, n := range nodes {
			if origLvl, ok := origLevels[n.ID]; ok {
				n.Level = origLvl
			}
			if n.ID == realID {
				found = n
			}
			searchDFS(n.Children)
		}
	}
	searchDFS(tree)
	if found == nil {
		return nil, nil, nil, nil, ErrNotFound
	}
	if found.ParentID != nil && *found.ParentID != "" {
		var pCode, pTitle string
		if err := s.db.QueryRowContext(ctx, s.rebind(`SELECT code, title FROM work_items WHERE id = ?`), *found.ParentID).Scan(&pCode, &pTitle); err == nil {
			found.ParentCode = pCode
			found.ParentTitle = pTitle
		}
	}

	comments, err := s.listItemComments(ctx, realID)
	if err != nil {
		return nil, nil, nil, nil, err
	}
	ledger, err := s.listItemLedger(ctx, realID)
	if err != nil {
		return nil, nil, nil, nil, err
	}

	subtasks := make([]*models.WorkItem, 0, len(found.Children))
	for _, ch := range found.Children {
		subtasks = append(subtasks, ch)
	}
	return found, comments, ledger, subtasks, nil
}

type CreateItemParams struct {
	ParentID       *string
	ItemType       string
	Title          string
	Description    string
	Area           string
	AssigneeID     string
	Status         string
	Priority       string
	Lexorank       *float64
	StartDate      string
	DueDate        string
	EstimatedHours float64
	DirectHours    float64
	SLATargetHours float64
	BlockedReason  string
	Note           string
	CustomValues   map[string]any
	Dependencies   []string
}

func isValidItemType(t string) bool {
	switch t {
	case "Epic", "Task", "Story", "Bug", "Sub-task":
		return true
	default:
		return false
	}
}

func (s *Store) resolveSpacePriority(ctx context.Context, spaceKey, rawPriority string) (string, error) {
	priorities, err := s.listPriorities(ctx, spaceKey)
	if err != nil {
		return "", err
	}
	trimmed := strings.TrimSpace(rawPriority)
	if trimmed == "" {
		for _, pr := range priorities {
			if pr.Key == "medium" {
				return "medium", nil
			}
		}
		if len(priorities) > 0 {
			return priorities[0].Key, nil
		}
		return "medium", nil
	}
	for _, pr := range priorities {
		if pr.Key == trimmed || strings.EqualFold(pr.Key, trimmed) {
			return pr.Key, nil
		}
	}
	return "", fmt.Errorf("%w: prioridade '%s' não existe no espaço %s", ErrInvalidInput, trimmed, spaceKey)
}

func (s *Store) CreateWorkItem(ctx context.Context, actor *models.User, spaceKey string, p CreateItemParams, now time.Time) (*models.WorkItem, error) {
	sp, err := s.GetSpace(ctx, spaceKey)
	if err != nil {
		return nil, err
	}
	p.Title = strings.TrimSpace(p.Title)
	if err := validateWorkItemTitle(p.Title); err != nil {
		return nil, err
	}
	if err := validateHoursBounds("direct_hours", p.DirectHours, MaxDirectHours); err != nil {
		return nil, err
	}
	if err := validateHoursBounds("estimated_hours", p.EstimatedHours, MaxEstimatedHours); err != nil {
		return nil, err
	}
	if err := validateHoursBounds("sla_target_hours", p.SLATargetHours, MaxSLATargetHours); err != nil {
		return nil, err
	}
	if err := validateDateRange(p.StartDate, p.DueDate); err != nil {
		return nil, err
	}
	if err := s.ensureAssigneeExists(ctx, p.AssigneeID); err != nil {
		return nil, err
	}

	statusesList, err := s.listStatuses(ctx, sp.Key)
	if err != nil {
		return nil, err
	}
	statusDefs, _, err := s.loadSpaceBehaviors(ctx, sp.Key)
	if err != nil {
		return nil, err
	}
	p.Status = strings.TrimSpace(p.Status)
	if p.Status == "" {
		if len(statusesList) > 0 {
			p.Status = statusesList[0].Key
		} else {
			p.Status = "BACKLOG"
		}
	}
	stDef, stExists := statusDefs[p.Status]
	if !stExists {
		return nil, fmt.Errorf("%w: status %s não existe no espaço %s", ErrInvalidInput, p.Status, sp.Key)
	}
	noteVal := strings.TrimSpace(p.Note)
	if noteVal == "" {
		noteVal = strings.TrimSpace(p.BlockedReason)
	}
	if stDef.RequiresNote && noteVal == "" {
		return nil, ErrNoteRequired
	}
	if stDef.RequiresNote {
		p.BlockedReason = noteVal
	}

	level := 0
	var cleanParentID *string
	if p.ParentID != nil && strings.TrimSpace(*p.ParentID) != "" {
		pid := strings.TrimSpace(*p.ParentID)
		pq := s.rebind(`SELECT id, level FROM work_items WHERE (id = ? OR UPPER(code) = UPPER(?)) AND space_key = ? AND archived_at IS NULL`)
		var realPID string
		var pLevel int
		if err := s.db.QueryRowContext(ctx, pq, pid, pid, sp.Key).Scan(&realPID, &pLevel); err != nil {
			return nil, fmt.Errorf("%w: parent_id inválido", ErrInvalidInput)
		}
		if pLevel >= 2 {
			return nil, fmt.Errorf("%w: profundidade máxima de 3 níveis atingida (Epic -> Task -> Sub-task)", ErrInvalidInput)
		}
		level = pLevel + 1
		cleanParentID = &realPID
	}

	if p.ItemType == "" {
		switch level {
		case 0:
			p.ItemType = "Task"
		case 1:
			p.ItemType = "Task"
		default:
			p.ItemType = "Sub-task"
		}
	}
	if !isValidItemType(p.ItemType) {
		return nil, fmt.Errorf("%w: item_type inválido (%s)", ErrInvalidInput, p.ItemType)
	}
	if p.ItemType == "Epic" && cleanParentID != nil {
		return nil, fmt.Errorf("%w: um Épico deve estar na raiz (level 0)", ErrInvalidInput)
	}
	resolvedPrio, err := s.resolveSpacePriority(ctx, sp.Key, p.Priority)
	if err != nil {
		return nil, err
	}
	p.Priority = resolvedPrio

	// Default start_date strictly to creation day (YYYY-MM-DD in BRT) when omitted
	p.StartDate = strings.TrimSpace(p.StartDate)
	if p.StartDate == "" {
		p.StartDate = now.In(sla.BRTLocation()).Format("2006-01-02")
	}
	if p.Area == "" {
		p.Area = actor.Area
		if p.Area == "" {
			p.Area = "Dados & IA"
		}
	}
	if p.SLATargetHours <= 0 {
		if p.EstimatedHours > 0 {
			p.SLATargetHours = p.EstimatedHours * 1.5
		} else {
			p.SLATargetHours = 24.0
		}
	}
	if p.CustomValues == nil {
		p.CustomValues = map[string]any{}
	}
	if p.Dependencies == nil {
		p.Dependencies = []string{}
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	var newNextSeq int64
	if err := tx.QueryRowContext(ctx, s.rebind(`UPDATE spaces SET next_seq = next_seq + 1 WHERE key = ? RETURNING next_seq`), sp.Key).Scan(&newNextSeq); err != nil {
		return nil, err
	}
	seq := newNextSeq - 1

	var rank float64
	if p.Lexorank != nil {
		rank = *p.Lexorank
	} else {
		var maxRank float64
		_ = tx.QueryRowContext(ctx, s.rebind(`SELECT COALESCE(MAX(lexorank), 0) FROM work_items WHERE space_key = ?`), sp.Key).Scan(&maxRank)
		rank = maxRank + 100.0
	}

	itemID := shortID("wi")
	code := fmt.Sprintf("%s-%d", sp.Key, seq)
	nowStr := formatTimeUTC(now)
	customJSON, _ := json.Marshal(p.CustomValues)
	depsJSON, _ := json.Marshal(p.Dependencies)

	var assigneeArg any
	if strings.TrimSpace(p.AssigneeID) != "" {
		assigneeArg = strings.TrimSpace(p.AssigneeID)
	}
	var parentArg any
	if cleanParentID != nil {
		parentArg = *cleanParentID
	}

	insQ := s.rebind(`
		INSERT INTO work_items (
			id, space_key, code, parent_id, level, item_type, title, description, area,
			assignee_id, status, priority, lexorank, start_date, due_date,
			estimated_hours, direct_hours, sla_target_hours,
			active_business_mins, blocked_business_mins, status_changed_at, blocked_reason,
			custom_values, dependencies, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?)
	`)
	if _, err := tx.ExecContext(ctx, insQ,
		itemID, sp.Key, code, parentArg, level, p.ItemType, p.Title, p.Description, p.Area,
		assigneeArg, p.Status, p.Priority, rank, p.StartDate, p.DueDate,
		p.EstimatedHours, p.DirectHours, p.SLATargetHours,
		nowStr, p.BlockedReason,
		string(customJSON), string(depsJSON), nowStr, nowStr,
	); err != nil {
		return nil, err
	}

	ledQ := s.rebind(`
		INSERT INTO issue_activity_ledger (id, space_key, item_id, actor_id, event_type, field_name, from_value, to_value, note, payload, created_at)
		VALUES (?, ?, ?, ?, 'created', 'status', '', ?, ?, '{}', ?)
	`)
	if _, err := tx.ExecContext(ctx, ledQ, shortID("led"), sp.Key, itemID, actor.ID, p.Status, noteVal, nowStr); err != nil {
		return nil, err
	}

	if err := tx.Commit(); err != nil {
		return nil, err
	}
	item, _, _, _, err := s.GetItemDetail(ctx, itemID, now)
	return item, err
}

type UpdateItemParams struct {
	HasParentID    bool
	ParentID       *string
	ItemType       *string
	Title          *string
	Description    *string
	Area           *string
	AssigneeID     *string
	Status         *string
	Priority       *string
	Lexorank       *float64
	StartDate      *string
	DueDate        *string
	EstimatedHours *float64
	DirectHours    *float64
	SLATargetHours *float64
	BlockedReason  *string
	Note           *string
	CustomValues   map[string]any
	Dependencies   *[]string
}

func (s *Store) UpdateWorkItem(ctx context.Context, actor *models.User, itemIDOrCode string, p UpdateItemParams, now time.Time) (*models.WorkItem, error) {
	realID, spaceKey, err := s.resolveSpaceForItem(ctx, itemIDOrCode)
	if err != nil {
		return nil, err
	}
	statusDefs, behaviors, err := s.loadSpaceBehaviors(ctx, spaceKey)
	if err != nil {
		return nil, err
	}
	var validatedPriority *string
	if p.Priority != nil && strings.TrimSpace(*p.Priority) != "" {
		resolvedPrio, err := s.resolveSpacePriority(ctx, spaceKey, *p.Priority)
		if err != nil {
			return nil, err
		}
		validatedPriority = &resolvedPrio
	}
	if p.Title != nil {
		if err := validateWorkItemTitle(*p.Title); err != nil {
			return nil, err
		}
	}
	if p.DirectHours != nil {
		if err := validateHoursBounds("direct_hours", *p.DirectHours, MaxDirectHours); err != nil {
			return nil, err
		}
	}
	if p.EstimatedHours != nil {
		if err := validateHoursBounds("estimated_hours", *p.EstimatedHours, MaxEstimatedHours); err != nil {
			return nil, err
		}
	}
	if p.SLATargetHours != nil {
		if err := validateHoursBounds("sla_target_hours", *p.SLATargetHours, MaxSLATargetHours); err != nil {
			return nil, err
		}
	}
	if p.StartDate != nil {
		if err := validateISODate("start_date", *p.StartDate); err != nil {
			return nil, err
		}
	}
	if p.DueDate != nil {
		if err := validateISODate("due_date", *p.DueDate); err != nil {
			return nil, err
		}
	}
	if p.AssigneeID != nil {
		if err := s.ensureAssigneeExists(ctx, *p.AssigneeID); err != nil {
			return nil, err
		}
	}
	wfCfg, _ := s.GetSpaceWorkflowConfig(ctx, spaceKey)

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	selQ := s.rebind(`
		SELECT parent_id, level, item_type, title, description, area, COALESCE(assignee_id, ''),
		       status, priority, lexorank, start_date, due_date,
		       estimated_hours, direct_hours, sla_target_hours,
		       active_business_mins, blocked_business_mins, status_changed_at, blocked_reason,
		       custom_values, dependencies
		FROM work_items WHERE id = ?
	`)
	var curParent sql.NullString
	var curLevel int
	var curType, curTitle, curDesc, curArea, curAssignee, curStatus, curPriority, curStart, curDue, curBlockedReason string
	var curRank, curEst, curDirect, curSLATarget float64
	var curActiveMins, curBlockedMins int
	var curStatusChangedRaw any
	var curCustomRaw, curDepsRaw string

	if err := tx.QueryRowContext(ctx, selQ, realID).Scan(
		&curParent, &curLevel, &curType, &curTitle, &curDesc, &curArea, &curAssignee,
		&curStatus, &curPriority, &curRank, &curStart, &curDue,
		&curEst, &curDirect, &curSLATarget,
		&curActiveMins, &curBlockedMins, &curStatusChangedRaw, &curBlockedReason,
		&curCustomRaw, &curDepsRaw,
	); err != nil {
		return nil, err
	}

	noteStr := ""
	if p.Note != nil {
		noteStr = strings.TrimSpace(*p.Note)
	}
	if p.BlockedReason != nil && strings.TrimSpace(*p.BlockedReason) != "" {
		curBlockedReason = strings.TrimSpace(*p.BlockedReason)
		if noteStr == "" {
			noteStr = curBlockedReason
		}
	}

	newStatus := curStatus
	newStatusChangedAt := scanTimeStr(curStatusChangedRaw)
	nowStr := formatTimeUTC(now)

	type pendingLedger struct {
		evType, field, fromV, toV, note string
	}
	var ledgerEvents []pendingLedger

	if p.Status != nil && strings.TrimSpace(*p.Status) != "" && *p.Status != curStatus {
		targetKey := strings.TrimSpace(*p.Status)
		stDef, ok := statusDefs[targetKey]
		if !ok {
			return nil, fmt.Errorf("%w: status %s inválido para %s", ErrInvalidInput, targetKey, spaceKey)
		}
		if stDef.RequiresNote && noteStr == "" {
			return nil, ErrNoteRequired
		}
		if wfCfg.RequireAssigneeOnActive && (stDef.SLABehavior == "active" || stDef.SLABehavior == "review") {
			effAssignee := curAssignee
			if p.AssigneeID != nil {
				effAssignee = strings.TrimSpace(*p.AssigneeID)
			}
			if effAssignee == "" {
				return nil, fmt.Errorf("%w: regra de workflow exige um responsável definido antes de mover para '%s'", ErrInvalidInput, stDef.Label)
			}
		}
		if wfCfg.EnforceWIPLimit && stDef.WIPLimit > 0 {
			var activeCount int
			cntQ := s.rebind(`SELECT COUNT(*) FROM work_items WHERE space_key = ? AND status = ? AND id <> ? AND archived_at IS NULL`)
			if err := tx.QueryRowContext(ctx, cntQ, spaceKey, targetKey, realID).Scan(&activeCount); err == nil && activeCount >= stDef.WIPLimit {
				return nil, fmt.Errorf("%w: regra de workflow — limite WIP (%d) atingido na coluna '%s'", ErrConflict, stDef.WIPLimit, stDef.Label)
			}
		}
		if stDef.RequiresNote {
			curBlockedReason = noteStr
		} else if behaviors[curStatus] == "paused" && stDef.SLABehavior != "paused" {
			curBlockedReason = ""
		}

		prevT := parseTimeOrZero(newStatusChangedAt)
		if !prevT.IsZero() && now.After(prevT) {
			delta := sla.BusinessMinutesBetween(prevT, now)
			switch behaviors[curStatus] {
			case "active", "review":
				curActiveMins += delta
			case "paused":
				curBlockedMins += delta
			}
		}
		newStatusChangedAt = nowStr
		ledgerEvents = append(ledgerEvents, pendingLedger{
			evType: "status_changed",
			field:  "status",
			fromV:  curStatus,
			toV:    targetKey,
			note:   noteStr,
		})
		newStatus = targetKey
	} else if p.Status != nil && *p.Status == curStatus {
		// Even if re-patching same status that requires note without any reason at all
		if stDef, ok := statusDefs[curStatus]; ok && stDef.RequiresNote && curBlockedReason == "" && noteStr == "" {
			return nil, ErrNoteRequired
		}
	}

	newParentArg := any(nil)
	if curParent.Valid && curParent.String != "" {
		newParentArg = curParent.String
	}
	newLevel := curLevel
	if p.HasParentID {
		if p.ParentID == nil || strings.TrimSpace(*p.ParentID) == "" {
			newParentArg = nil
			newLevel = 0
		} else {
			pid := strings.TrimSpace(*p.ParentID)
			if pid == realID {
				return nil, fmt.Errorf("%w: ticket não pode ser pai de si mesmo", ErrInvalidInput)
			}
			var realPID string
			var pLevel int
			var pParent sql.NullString
			if err := tx.QueryRowContext(ctx, s.rebind(`SELECT id, level, parent_id FROM work_items WHERE (id = ? OR UPPER(code) = UPPER(?)) AND space_key = ? AND archived_at IS NULL`), pid, pid, spaceKey).Scan(&realPID, &pLevel, &pParent); err != nil {
				return nil, fmt.Errorf("%w: parent_id não encontrado", ErrInvalidInput)
			}
			if realPID == realID || (pParent.Valid && pParent.String == realID) {
				return nil, fmt.Errorf("%w: referência circular detectada na hierarquia", ErrInvalidInput)
			}
			if pLevel >= 2 {
				return nil, fmt.Errorf("%w: profundidade máxima de 3 níveis excedida", ErrInvalidInput)
			}
			newParentArg = realPID
			newLevel = pLevel + 1
		}
	}

	if p.ItemType != nil && *p.ItemType != "" {
		if !isValidItemType(*p.ItemType) {
			return nil, fmt.Errorf("%w: item_type inválido", ErrInvalidInput)
		}
		curType = *p.ItemType
	}
	if p.Title != nil && strings.TrimSpace(*p.Title) != "" && *p.Title != curTitle {
		ledgerEvents = append(ledgerEvents, pendingLedger{"field_updated", "title", curTitle, strings.TrimSpace(*p.Title), ""})
		curTitle = strings.TrimSpace(*p.Title)
	}
	if p.Description != nil && *p.Description != curDesc {
		ledgerEvents = append(ledgerEvents, pendingLedger{"field_updated", "description", "updated", "updated", ""})
		curDesc = *p.Description
	}
	if p.Area != nil && strings.TrimSpace(*p.Area) != "" {
		curArea = strings.TrimSpace(*p.Area)
	}
	if p.AssigneeID != nil {
		trimmed := strings.TrimSpace(*p.AssigneeID)
		if trimmed != curAssignee {
			ledgerEvents = append(ledgerEvents, pendingLedger{"field_updated", "assignee_id", curAssignee, trimmed, ""})
			curAssignee = trimmed
		}
	}
	if validatedPriority != nil && *validatedPriority != curPriority {
		ledgerEvents = append(ledgerEvents, pendingLedger{"field_updated", "priority", curPriority, *validatedPriority, ""})
		curPriority = *validatedPriority
	}
	if p.Lexorank != nil {
		curRank = *p.Lexorank
	}
	if p.StartDate != nil {
		curStart = *p.StartDate
	}
	if p.DueDate != nil {
		curDue = *p.DueDate
	}
	if p.StartDate != nil || p.DueDate != nil {
		if err := validateDateRange(curStart, curDue); err != nil {
			return nil, err
		}
	}
	if p.EstimatedHours != nil {
		curEst = *p.EstimatedHours
	}
	if p.DirectHours != nil && *p.DirectHours != curDirect {
		ledgerEvents = append(ledgerEvents, pendingLedger{
			evType: "hours_logged",
			field:  "direct_hours",
			fromV:  fmt.Sprintf("%.1f", curDirect),
			toV:    fmt.Sprintf("%.1f", *p.DirectHours),
			note:   noteStr,
		})
		curDirect = *p.DirectHours
	}
	if p.SLATargetHours != nil && *p.SLATargetHours > 0 {
		curSLATarget = *p.SLATargetHours
	}

	curCustomMap := map[string]any{}
	_ = json.Unmarshal([]byte(curCustomRaw), &curCustomMap)
	if curCustomMap == nil {
		curCustomMap = map[string]any{}
	}
	if p.CustomValues != nil {
		for k, v := range p.CustomValues {
			curCustomMap[k] = v
		}
		ledgerEvents = append(ledgerEvents, pendingLedger{"field_updated", "custom_values", "", "updated", ""})
	}
	newCustomBytes, _ := json.Marshal(curCustomMap)

	curDeps := []string{}
	_ = json.Unmarshal([]byte(curDepsRaw), &curDeps)
	if p.Dependencies != nil {
		curDeps = *p.Dependencies
		if curDeps == nil {
			curDeps = []string{}
		}
	}
	newDepsBytes, _ := json.Marshal(curDeps)

	var assigneeArg any
	if curAssignee != "" {
		assigneeArg = curAssignee
	}

	updQ := s.rebind(`
		UPDATE work_items SET
			parent_id = ?, level = ?, item_type = ?, title = ?, description = ?, area = ?,
			assignee_id = ?, status = ?, priority = ?, lexorank = ?, start_date = ?, due_date = ?,
			estimated_hours = ?, direct_hours = ?, sla_target_hours = ?,
			active_business_mins = ?, blocked_business_mins = ?, status_changed_at = ?, blocked_reason = ?,
			custom_values = ?, dependencies = ?, updated_at = ?
		WHERE id = ?
	`)
	if _, err := tx.ExecContext(ctx, updQ,
		newParentArg, newLevel, curType, curTitle, curDesc, curArea,
		assigneeArg, newStatus, curPriority, curRank, curStart, curDue,
		curEst, curDirect, curSLATarget,
		curActiveMins, curBlockedMins, newStatusChangedAt, curBlockedReason,
		string(newCustomBytes), string(newDepsBytes), nowStr,
		realID,
	); err != nil {
		return nil, err
	}

	ledQ := s.rebind(`
		INSERT INTO issue_activity_ledger (id, space_key, item_id, actor_id, event_type, field_name, from_value, to_value, note, payload, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', ?)
	`)
	for _, ev := range ledgerEvents {
		if _, err := tx.ExecContext(ctx, ledQ, shortID("led"), spaceKey, realID, actor.ID, ev.evType, ev.field, ev.fromV, ev.toV, ev.note, nowStr); err != nil {
			return nil, err
		}
	}

	if err := tx.Commit(); err != nil {
		return nil, err
	}
	updated, _, _, _, err := s.GetItemDetail(ctx, realID, now)
	return updated, err
}

func (s *Store) AddComment(ctx context.Context, actor *models.User, itemIDOrCode, body string, now time.Time) (*models.Comment, string, error) {
	realID, spaceKey, err := s.resolveSpaceForItem(ctx, itemIDOrCode)
	if err != nil {
		return nil, "", err
	}
	body = strings.TrimSpace(body)
	if body == "" {
		return nil, "", fmt.Errorf("%w: corpo do comentário vazio", ErrInvalidInput)
	}
	nowStr := formatTimeUTC(now)
	cid := shortID("cmt")

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, "", err
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.ExecContext(ctx, s.rebind(`INSERT INTO item_comments (id, item_id, author_id, body, created_at) VALUES (?, ?, ?, ?, ?)`), cid, realID, actor.ID, body, nowStr); err != nil {
		return nil, "", err
	}
	if _, err := tx.ExecContext(ctx, s.rebind(`UPDATE work_items SET updated_at = ? WHERE id = ?`), nowStr, realID); err != nil {
		return nil, "", err
	}
	snippet := body
	if len(snippet) > 120 {
		snippet = snippet[:120] + "..."
	}
	if _, err := tx.ExecContext(ctx, s.rebind(`
		INSERT INTO issue_activity_ledger (id, space_key, item_id, actor_id, event_type, field_name, from_value, to_value, note, payload, created_at)
		VALUES (?, ?, ?, ?, 'comment_added', 'comment', '', ?, ?, '{}', ?)
	`), shortID("led"), spaceKey, realID, actor.ID, cid, snippet, nowStr); err != nil {
		return nil, "", err
	}

	if err := tx.Commit(); err != nil {
		return nil, "", err
	}
	return &models.Comment{
		ID:             cid,
		ItemID:         realID,
		AuthorID:       actor.ID,
		AuthorName:     actor.Name,
		AuthorInitials: actor.Initials,
		Body:           body,
		CreatedAt:      nowStr,
	}, spaceKey, nil
}

func (s *Store) ArchiveWorkItem(ctx context.Context, actor *models.User, itemIDOrCode string, now time.Time) (string, error) {
	realID, spaceKey, err := s.resolveSpaceForItem(ctx, itemIDOrCode)
	if err != nil {
		return "", err
	}
	nowStr := formatTimeUTC(now)

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return "", err
	}
	defer func() { _ = tx.Rollback() }()

	// Archive item, direct children, and grandchildren
	if _, err := tx.ExecContext(ctx, s.rebind(`
		UPDATE work_items SET archived_at = ?, updated_at = ?
		WHERE id = ? OR parent_id = ? OR parent_id IN (SELECT id FROM work_items WHERE parent_id = ?)
	`), nowStr, nowStr, realID, realID, realID); err != nil {
		return "", err
	}
	if _, err := tx.ExecContext(ctx, s.rebind(`
		INSERT INTO issue_activity_ledger (id, space_key, item_id, actor_id, event_type, field_name, from_value, to_value, note, payload, created_at)
		VALUES (?, ?, ?, ?, 'archived', 'archived_at', '', ?, 'Ticket arquivado (soft-archive)', '{}', ?)
	`), shortID("led"), spaceKey, realID, actor.ID, nowStr, nowStr); err != nil {
		return "", err
	}

	if err := tx.Commit(); err != nil {
		return "", err
	}
	return spaceKey, nil
}

// ============================================================================
// Tab 1: Space Overview + SLA + Hours Allocation
// ============================================================================

func (s *Store) GetSpaceOverview(ctx context.Context, spaceKey string, now time.Time) (*models.OverviewResponse, error) {
	sp, err := s.GetSpace(ctx, spaceKey)
	if err != nil {
		return nil, err
	}
	statuses, err := s.listStatuses(ctx, sp.Key)
	if err != nil {
		return nil, err
	}
	behaviors := make(map[string]string, len(statuses))
	for _, st := range statuses {
		behaviors[st.Key] = st.SLABehavior
	}

	flat, _, _, _, err := s.ListSpaceItems(ctx, sp.Key, "", "", "", "", now)
	if err != nil {
		return nil, err
	}

	brtNow := now.In(sla.BRTLocation())
	sevenDaysAgo := now.AddDate(0, 0, -7)
	todayStr := brtNow.Format("2006-01-02")
	next7Str := brtNow.AddDate(0, 0, 7).Format("2006-01-02")

	var kpis models.KPIs7D
	statusCounts := make(map[string]int)
	typeCounts := make(map[string]int)

	type userAgg struct {
		id, name, initials string
		count              int
		hours              float64
	}
	byUser := make(map[string]*userAgg)
	byArea := make(map[string]float64)

	var onTrack, atRisk, breached int
	var sumActiveMins, sumBlockedMins int

	for _, it := range flat {
		statusCounts[it.Status]++
		typeCounts[it.ItemType]++

		updT := parseTimeOrZero(it.UpdatedAt)
		creT := parseTimeOrZero(it.CreatedAt)
		beh := behaviors[it.Status]

		if !updT.IsZero() && !updT.Before(sevenDaysAgo) {
			kpis.Updated7D++
			if beh == "completed" {
				kpis.Completed7D++
			}
		}
		if !creT.IsZero() && !creT.Before(sevenDaysAgo) {
			kpis.Created7D++
		}
		if beh != "completed" && it.DueDate != "" && it.DueDate >= todayStr && it.DueDate <= next7Str {
			kpis.DueNext7D++
		}

		switch it.SLAStatus {
		case "breached":
			breached++
		case "at_risk":
			atRisk++
		default:
			onTrack++
		}
		sumActiveMins += it.ActiveBusinessMins
		sumBlockedMins += it.BlockedBusinessMins

		isLeaf := it.ProgressBreakdown.ChildrenCount == 0
		leafHours := 0.0
		if isLeaf {
			leafHours = it.DirectHours
			areaName := it.Area
			if areaName == "" {
				areaName = "Geral"
			}
			byArea[areaName] += leafHours
		}

		if it.AssigneeID != "" {
			agg, ok := byUser[it.AssigneeID]
			if !ok {
				agg = &userAgg{id: it.AssigneeID, name: it.AssigneeName, initials: it.AssigneeInitials}
				byUser[it.AssigneeID] = agg
			}
			agg.count++
			agg.hours += leafHours
		}
	}

	byStatusOut := make([]models.StatusCount, 0, len(statuses))
	for _, st := range statuses {
		byStatusOut = append(byStatusOut, models.StatusCount{
			Key:   st.Key,
			Label: st.Label,
			Color: st.Color,
			Count: statusCounts[st.Key],
		})
	}

	byTypeOut := make([]models.TypeCount, 0, len(typeCounts))
	for tp, cnt := range typeCounts {
		byTypeOut = append(byTypeOut, models.TypeCount{Type: tp, Count: cnt})
	}
	sort.Slice(byTypeOut, func(i, j int) bool {
		if byTypeOut[i].Count != byTypeOut[j].Count {
			return byTypeOut[i].Count > byTypeOut[j].Count
		}
		return byTypeOut[i].Type < byTypeOut[j].Type
	})

	byAssigneeOut := make([]models.AssigneeMetric, 0, len(byUser))
	for _, u := range byUser {
		byAssigneeOut = append(byAssigneeOut, models.AssigneeMetric{
			AssigneeID:     u.id,
			Name:           u.name,
			Initials:       u.initials,
			Count:          u.count,
			AllocatedHours: sla.Round1(u.hours),
		})
	}
	sort.Slice(byAssigneeOut, func(i, j int) bool {
		if byAssigneeOut[i].AllocatedHours != byAssigneeOut[j].AllocatedHours {
			return byAssigneeOut[i].AllocatedHours > byAssigneeOut[j].AllocatedHours
		}
		return byAssigneeOut[i].Count > byAssigneeOut[j].Count
	})

	hoursByAreaOut := make([]models.AreaHours, 0, len(byArea))
	for ar, hrs := range byArea {
		hoursByAreaOut = append(hoursByAreaOut, models.AreaHours{Area: ar, Hours: sla.Round1(hrs)})
	}
	sort.Slice(hoursByAreaOut, func(i, j int) bool {
		if hoursByAreaOut[i].Hours != hoursByAreaOut[j].Hours {
			return hoursByAreaOut[i].Hours > hoursByAreaOut[j].Hours
		}
		return hoursByAreaOut[i].Area < hoursByAreaOut[j].Area
	})

	total := len(flat)
	var compliancePct, avgActiveH, avgBlockedH float64
	if total > 0 {
		compliancePct = sla.Round1(float64(total-breached) * 100.0 / float64(total))
		avgActiveH = sla.Round1((float64(sumActiveMins) / 60.0) / float64(total))
		avgBlockedH = sla.Round1((float64(sumBlockedMins) / 60.0) / float64(total))
	} else {
		compliancePct = 100.0
	}

	return &models.OverviewResponse{
		KPIs7D:      kpis,
		TotalItems:  total,
		ByStatus:    byStatusOut,
		ByType:      byTypeOut,
		ByAssignee:  byAssigneeOut,
		SLASummary: models.SLASummary{
			OnTrackCount:    onTrack,
			AtRiskCount:     atRisk,
			BreachedCount:   breached,
			CompliancePct:   compliancePct,
			AvgActiveHours:  avgActiveH,
			AvgBlockedHours: avgBlockedH,
		},
		HoursByArea: hoursByAreaOut,
		WidgetOrder: sp.WidgetOrder,
	}, nil
}

// ============================================================================
// PermaTrack Worklogs & N0 Daily Draft Extraction
// ============================================================================

type WorklogCandidate struct {
	Item                models.WorkItem
	ActiveBusinessMins  int
	BlockedBusinessMins int
	SuggestedHours      float64
	LedgerEvents        []models.LedgerEvent
	Comments            []models.Comment
}

func (s *Store) ListWorklogs(ctx context.Context, spaceKey, assigneeID string) ([]models.Worklog, models.WorklogSummary, error) {
	return s.ListWorklogsForSpaces(ctx, nil, spaceKey, assigneeID)
}

func (s *Store) ListWorklogsForSpaces(ctx context.Context, allowedSpaces []string, spaceKey, assigneeID string) ([]models.Worklog, models.WorklogSummary, error) {
	if allowedSpaces != nil && len(allowedSpaces) == 0 {
		return []models.Worklog{}, models.WorklogSummary{
			DailyCapacityHours: sla.DefaultDailyCap,
			SLAOnTrackPct:      100.0,
		}, nil
	}
	base := `
		SELECT
			wl.id, wl.space_key, wl.item_id, w.code, w.title,
			wl.assignee_id, u.name, u.initials, w.area,
			wl.work_date, wl.active_business_mins, wl.blocked_business_mins,
			wl.suggested_hours, wl.allocated_hours, wl.applied_hours,
			wl.sla_status, wl.ai_justification, wl.final_justification,
			wl.approval_status, COALESCE(wl.approved_by, ''),
			wl.created_at, wl.updated_at
		FROM permatrack_worklogs wl
		JOIN work_items w ON w.id = wl.item_id
		JOIN users u ON u.id = wl.assignee_id
		WHERE w.archived_at IS NULL
	`
	var args []any
	if allowedSpaces != nil {
		placeholders := make([]string, len(allowedSpaces))
		for i, sk := range allowedSpaces {
			placeholders[i] = "?"
			args = append(args, strings.ToUpper(strings.TrimSpace(sk)))
		}
		base += ` AND UPPER(wl.space_key) IN (` + strings.Join(placeholders, ",") + `)`
	}
	if strings.TrimSpace(spaceKey) != "" {
		base += ` AND UPPER(wl.space_key) = UPPER(?)`
		args = append(args, strings.TrimSpace(spaceKey))
	}
	if strings.TrimSpace(assigneeID) != "" {
		base += ` AND wl.assignee_id = ?`
		args = append(args, strings.TrimSpace(assigneeID))
	}
	base += ` ORDER BY wl.work_date DESC, wl.updated_at DESC, w.code ASC`

	rows, err := s.db.QueryContext(ctx, s.rebind(base), args...)
	if err != nil {
		return nil, models.WorklogSummary{}, err
	}
	defer rows.Close()

	out := make([]models.Worklog, 0, 24)
	var sum models.WorklogSummary
	sum.DailyCapacityHours = sla.DefaultDailyCap
	onTrackCnt := 0

	for rows.Next() {
		var wl models.Worklog
		var createdRaw, updatedRaw any
		if err := rows.Scan(
			&wl.ID, &wl.SpaceKey, &wl.ItemID, &wl.ItemCode, &wl.ItemTitle,
			&wl.AssigneeID, &wl.AssigneeName, &wl.AssigneeInitials, &wl.Area,
			&wl.WorkDate, &wl.ActiveBusinessMins, &wl.BlockedBusinessMins,
			&wl.SuggestedHours, &wl.AllocatedHours, &wl.AppliedHours,
			&wl.SLAStatus, &wl.AIJustification, &wl.FinalJustification,
			&wl.ApprovalStatus, &wl.ApprovedBy,
			&createdRaw, &updatedRaw,
		); err != nil {
			return nil, models.WorklogSummary{}, err
		}
		wl.CreatedAt = scanTimeStr(createdRaw)
		wl.UpdatedAt = scanTimeStr(updatedRaw)
		out = append(out, wl)

		sum.TotalHours += wl.AllocatedHours
		switch wl.ApprovalStatus {
		case "confirmed_by_user":
			sum.ConfirmedHours += wl.AllocatedHours
			sum.ConfirmedCount++
		case "approved_by_manager":
			sum.ApprovedHours += wl.AllocatedHours
			sum.ApprovedCount++
		default:
			sum.DraftHours += wl.AllocatedHours
			sum.DraftCount++
		}
		if wl.SLAStatus != "breached" {
			onTrackCnt++
		}
	}
	sum.TotalHours = sla.Round1(sum.TotalHours)
	sum.DraftHours = sla.Round1(sum.DraftHours)
	sum.ConfirmedHours = sla.Round1(sum.ConfirmedHours)
	sum.ApprovedHours = sla.Round1(sum.ApprovedHours)
	if len(out) > 0 {
		sum.SLAOnTrackPct = sla.Round1(float64(onTrackCnt) * 100.0 / float64(len(out)))
	} else {
		sum.SLAOnTrackPct = 100.0
	}
	return out, sum, rows.Err()
}

func (s *Store) ExtractCandidatesForDate(ctx context.Context, spaceKey, assigneeID, targetDate string, now time.Time) ([]WorklogCandidate, error) {
	sp, err := s.GetSpace(ctx, spaceKey)
	if err != nil {
		return nil, err
	}
	_, behaviors, err := s.loadSpaceBehaviors(ctx, sp.Key)
	if err != nil {
		return nil, err
	}
	flat, _, _, _, err := s.ListSpaceItems(ctx, sp.Key, "", "", "", "", now)
	if err != nil {
		return nil, err
	}

	type rawCand struct {
		item        models.WorkItem
		activeMins  int
		blockedMins int
		ledger      []models.LedgerEvent
		comments    []models.Comment
	}
	var cands []rawCand
	rawMinsMap := make(map[string]int)

	for _, it := range flat {
		// Focus on leaf tickets (Tasks/Bugs/Sub-tasks without children) so parent Epics aren't double-counted
		if it.ProgressBreakdown.ChildrenCount > 0 {
			continue
		}
		ledger, err := s.listItemLedger(ctx, it.ID)
		if err != nil {
			return nil, err
		}
		comments, err := s.listItemComments(ctx, it.ID)
		if err != nil {
			return nil, err
		}

		actorTouched := false
		for _, ev := range ledger {
			if ev.ActorID == assigneeID {
				t := parseTimeOrZero(ev.CreatedAt)
				if !t.IsZero() && t.In(sla.BRTLocation()).Format("2006-01-02") == targetDate {
					actorTouched = true
					break
				}
			}
		}
		if !actorTouched {
			for _, cm := range comments {
				if cm.AuthorID == assigneeID {
					t := parseTimeOrZero(cm.CreatedAt)
					if !t.IsZero() && t.In(sla.BRTLocation()).Format("2006-01-02") == targetDate {
						actorTouched = true
						break
					}
				}
			}
		}

		if it.AssigneeID != assigneeID && !actorTouched {
			continue
		}

		actMins, blkMins, touchedOnDate := sla.ComputeDayLedgerMinutes(ledger, it.Status, it.CreatedAt, behaviors, targetDate, now)
		beh := behaviors[it.Status]
		if actMins == 0 && (actorTouched || touchedOnDate) {
			// Minimum 60m floor when an engineer actively moved/commented on the ticket on targetDate
			actMins = 60
		} else if actMins == 0 && it.AssigneeID == assigneeID && (beh == "active" || beh == "review") {
			// Ticket currently in active execution assigned to user
			actMins = 120
		}
		if actMins == 0 && blkMins == 0 {
			continue
		}
		if actMins == 0 && blkMins > 0 {
			// Ticket spent the day blocked; attribute 30m coordination/unblocking check
			actMins = 30
		}

		cands = append(cands, rawCand{
			item:        *it,
			activeMins:  actMins,
			blockedMins: blkMins,
			ledger:      ledger,
			comments:    comments,
		})
		rawMinsMap[it.ID] = actMins
	}

	// Fallback: if user had no active tickets on a weekend/empty date, inspect their active/recent leaf items in the space
	if len(cands) == 0 {
		for _, it := range flat {
			if it.ProgressBreakdown.ChildrenCount > 0 || it.AssigneeID != assigneeID {
				continue
			}
			beh := behaviors[it.Status]
			if beh == "active" || beh == "review" || beh == "paused" {
				ledger, _ := s.listItemLedger(ctx, it.ID)
				comments, _ := s.listItemComments(ctx, it.ID)
				mins := 180
				if it.ActiveBusinessMins > 0 && it.ActiveBusinessMins < 240 {
					mins = it.ActiveBusinessMins
				}
				cands = append(cands, rawCand{
					item:        *it,
					activeMins:  mins,
					blockedMins: it.BlockedBusinessMins,
					ledger:      ledger,
					comments:    comments,
				})
				rawMinsMap[it.ID] = mins
			}
		}
	}

	proRated := sla.ProportionalDailyHours(rawMinsMap, sla.DefaultDailyCap)
	out := make([]WorklogCandidate, 0, len(cands))
	for _, c := range cands {
		out = append(out, WorklogCandidate{
			Item:                c.item,
			ActiveBusinessMins:  c.activeMins,
			BlockedBusinessMins: c.blockedMins,
			SuggestedHours:      proRated[c.item.ID],
			LedgerEvents:        c.ledger,
			Comments:            c.comments,
		})
	}
	return out, nil
}

func (s *Store) UpsertDraftWorklogs(ctx context.Context, drafts []models.Worklog, now time.Time) ([]models.Worklog, error) {
	nowStr := formatTimeUTC(now)
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	savedIDs := make([]string, 0, len(drafts))
	for _, d := range drafts {
		var existingID, existingStatus string
		chkQ := s.rebind(`SELECT id, approval_status FROM permatrack_worklogs WHERE item_id = ? AND assignee_id = ? AND work_date = ?`)
		err := tx.QueryRowContext(ctx, chkQ, d.ItemID, d.AssigneeID, d.WorkDate).Scan(&existingID, &existingStatus)
		if errors.Is(err, sql.ErrNoRows) {
			wid := shortID("wl")
			insQ := s.rebind(`
				INSERT INTO permatrack_worklogs (
					id, space_key, item_id, assignee_id, work_date,
					active_business_mins, blocked_business_mins, suggested_hours, allocated_hours, applied_hours,
					sla_status, ai_justification, final_justification, approval_status, created_at, updated_at
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, 'draft', ?, ?)
			`)
			if _, err := tx.ExecContext(ctx, insQ,
				wid, d.SpaceKey, d.ItemID, d.AssigneeID, d.WorkDate,
				d.ActiveBusinessMins, d.BlockedBusinessMins, d.SuggestedHours, d.AllocatedHours,
				d.SLAStatus, d.AIJustification, d.AIJustification, nowStr, nowStr,
			); err != nil {
				return nil, err
			}
			savedIDs = append(savedIDs, wid)
			continue
		}
		if err != nil {
			return nil, err
		}
		// Only overwrite if still in draft status
		if existingStatus == "draft" {
			updQ := s.rebind(`
				UPDATE permatrack_worklogs SET
					active_business_mins = ?, blocked_business_mins = ?,
					suggested_hours = ?, allocated_hours = ?, sla_status = ?,
					ai_justification = ?, final_justification = ?, updated_at = ?
				WHERE id = ?
			`)
			if _, err := tx.ExecContext(ctx, updQ,
				d.ActiveBusinessMins, d.BlockedBusinessMins,
				d.SuggestedHours, d.AllocatedHours, d.SLAStatus,
				d.AIJustification, d.AIJustification, nowStr,
				existingID,
			); err != nil {
				return nil, err
			}
		}
		savedIDs = append(savedIDs, existingID)
	}

	if err := tx.Commit(); err != nil {
		return nil, err
	}

	out := make([]models.Worklog, 0, len(savedIDs))
	for _, id := range savedIDs {
		if wl, err := s.GetWorklogByID(ctx, id); err == nil {
			out = append(out, *wl)
		}
	}
	return out, nil
}

func (s *Store) GetWorklogByID(ctx context.Context, worklogID string) (*models.Worklog, error) {
	q := s.rebind(`
		SELECT
			wl.id, wl.space_key, wl.item_id, w.code, w.title,
			wl.assignee_id, u.name, u.initials, w.area,
			wl.work_date, wl.active_business_mins, wl.blocked_business_mins,
			wl.suggested_hours, wl.allocated_hours, wl.applied_hours,
			wl.sla_status, wl.ai_justification, wl.final_justification,
			wl.approval_status, COALESCE(wl.approved_by, ''),
			wl.created_at, wl.updated_at
		FROM permatrack_worklogs wl
		JOIN work_items w ON w.id = wl.item_id
		JOIN users u ON u.id = wl.assignee_id
		WHERE wl.id = ?
	`)
	var wl models.Worklog
	var createdRaw, updatedRaw any
	err := s.db.QueryRowContext(ctx, q, worklogID).Scan(
		&wl.ID, &wl.SpaceKey, &wl.ItemID, &wl.ItemCode, &wl.ItemTitle,
		&wl.AssigneeID, &wl.AssigneeName, &wl.AssigneeInitials, &wl.Area,
		&wl.WorkDate, &wl.ActiveBusinessMins, &wl.BlockedBusinessMins,
		&wl.SuggestedHours, &wl.AllocatedHours, &wl.AppliedHours,
		&wl.SLAStatus, &wl.AIJustification, &wl.FinalJustification,
		&wl.ApprovalStatus, &wl.ApprovedBy,
		&createdRaw, &updatedRaw,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	wl.CreatedAt = scanTimeStr(createdRaw)
	wl.UpdatedAt = scanTimeStr(updatedRaw)
	return &wl, nil
}

func (s *Store) UpdateWorklog(ctx context.Context, actor *models.User, worklogID string, allocatedHours *float64, finalJustification *string, approvalStatus *string, now time.Time) (*models.Worklog, error) {
	if allocatedHours != nil {
		if err := validateHoursBounds("allocated_hours", *allocatedHours, MaxWorklogHours); err != nil {
			return nil, err
		}
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	selQ := s.rebind(`
		SELECT space_key, item_id, assignee_id, allocated_hours, applied_hours, final_justification, approval_status, COALESCE(approved_by, '')
		FROM permatrack_worklogs WHERE id = ?
	`)
	var spaceKey, itemID, assigneeID, curJust, curStatus, curApprovedBy string
	var curAlloc, curApplied float64
	if err := tx.QueryRowContext(ctx, selQ, worklogID).Scan(&spaceKey, &itemID, &assigneeID, &curAlloc, &curApplied, &curJust, &curStatus, &curApprovedBy); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, err
	}

	if allocatedHours != nil && *allocatedHours >= 0 {
		curAlloc = sla.Round1(*allocatedHours)
	}
	if finalJustification != nil {
		curJust = strings.TrimSpace(*finalJustification)
	}
	if approvalStatus != nil && *approvalStatus != "" {
		switch *approvalStatus {
		case "draft", "confirmed_by_user", "approved_by_manager":
			curStatus = *approvalStatus
		default:
			return nil, fmt.Errorf("%w: approval_status inválido (%s)", ErrInvalidInput, *approvalStatus)
		}
		if curStatus == "approved_by_manager" {
			curApprovedBy = actor.ID
		}
	}

	targetApplied := 0.0
	if curStatus == "confirmed_by_user" || curStatus == "approved_by_manager" {
		targetApplied = curAlloc
	}
	delta := sla.Round1(targetApplied - curApplied)

	nowStr := formatTimeUTC(now)
	var approvedArg any
	if curApprovedBy != "" {
		approvedArg = curApprovedBy
	}

	updWL := s.rebind(`
		UPDATE permatrack_worklogs SET
			allocated_hours = ?, applied_hours = ?, final_justification = ?,
			approval_status = ?, approved_by = ?, updated_at = ?
		WHERE id = ?
	`)
	if _, err := tx.ExecContext(ctx, updWL, curAlloc, targetApplied, curJust, curStatus, approvedArg, nowStr, worklogID); err != nil {
		return nil, err
	}

	if delta != 0 {
		var itemDirect float64
		if err := tx.QueryRowContext(ctx, s.rebind(`SELECT direct_hours FROM work_items WHERE id = ?`), itemID).Scan(&itemDirect); err != nil {
			return nil, err
		}
		newDirect := sla.Round1(itemDirect + delta)
		if newDirect < 0 {
			newDirect = 0
		}
		if _, err := tx.ExecContext(ctx, s.rebind(`UPDATE work_items SET direct_hours = ?, updated_at = ? WHERE id = ?`), newDirect, nowStr, itemID); err != nil {
			return nil, err
		}
		if _, err := tx.ExecContext(ctx, s.rebind(`
			INSERT INTO issue_activity_ledger (id, space_key, item_id, actor_id, event_type, field_name, from_value, to_value, note, payload, created_at)
			VALUES (?, ?, ?, ?, 'hours_logged', 'direct_hours', ?, ?, ?, '{}', ?)
		`), shortID("led"), spaceKey, itemID, actor.ID, fmt.Sprintf("%.1f", itemDirect), fmt.Sprintf("%.1f", newDirect), curJust, nowStr); err != nil {
			return nil, err
		}
	}

	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return s.GetWorklogByID(ctx, worklogID)
}
