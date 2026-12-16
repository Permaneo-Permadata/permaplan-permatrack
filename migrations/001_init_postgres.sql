-- =============================================================================
-- PermaPlan + PermaTrack (SYS-PLAN-SYS-TRACK)
-- Migration 001: Production Schema V2 (Google IAM + Multi-Space Isolation + No-Code)
-- PostgreSQL 16+
-- Follows Supabase/Postgres Best Practices:
--   - text, timestamptz, boolean, double precision, jsonb
--   - Explicit foreign key indexes & partial indexes for soft-archive
--   - GIN indexes on JSONB custom_values, dependencies, and ledger payload
--   - Zero hardcoded credentials (POL-SEGREDOS)
-- =============================================================================

begin;

-- 1. Users & Global Directory
create table if not exists users (
    id text primary key,
    name text not null,
    email text not null unique,
    initials text not null,
    area text not null default 'Dados & IA',
    role text not null default 'viewer' check (role in ('viewer', 'edit', 'manager', 'admin')),
    active boolean not null default true,
    password_hash text not null default '',
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create index if not exists users_role_active_idx on users (role) where active = true;
create index if not exists users_email_lower_idx on users (lower(email));

-- 2. Authenticated Sessions
create table if not exists sessions (
    token text primary key,
    user_id text not null references users(id) on delete cascade,
    expires_at timestamptz not null,
    created_at timestamptz not null default now()
);

create index if not exists sessions_user_id_idx on sessions (user_id);
create index if not exists sessions_expires_at_idx on sessions (expires_at);

-- 3. RBAC Audit Log (Governance & Anti-Lockout Traceability)
create table if not exists rbac_audit_log (
    id text primary key,
    actor_id text not null references users(id),
    actor_name text not null,
    target_user_id text not null references users(id),
    target_user_name text not null,
    action text not null,
    old_value text not null default '',
    new_value text not null default '',
    details text not null default '',
    created_at timestamptz not null default now()
);

create index if not exists rbac_audit_actor_id_idx on rbac_audit_log (actor_id);
create index if not exists rbac_audit_target_user_id_idx on rbac_audit_log (target_user_id);
create index if not exists rbac_audit_created_at_idx on rbac_audit_log (created_at desc);

-- 4. Spaces (PDTI, PLI, PTI, COM, FIN, ...)
create table if not exists spaces (
    id text primary key,
    key text not null unique,
    name text not null,
    description text not null default '',
    next_seq bigint not null default 1,
    widget_order jsonb not null default '["kpis_7d","donuts_row","sla_health","hours_allocation"]'::jsonb,
    created_at timestamptz not null default now()
);

-- 5. Per-Space IAM Memberships (space_admin, editor, user)
create table if not exists space_memberships (
    id text primary key,
    space_key text not null references spaces(key) on delete cascade,
    user_email text not null,
    space_role text not null check (space_role in ('space_admin', 'editor', 'user')),
    granted_by text not null default '',
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    unique (space_key, user_email)
);

create index if not exists space_memberships_user_email_idx on space_memberships (user_email);
create index if not exists space_memberships_email_lower_idx on space_memberships (lower(user_email));
create index if not exists space_memberships_space_key_idx on space_memberships (space_key);

-- 6. No-Code Kanban Status Columns per Space (7 Default Statuses, editable & deletable)
create table if not exists space_statuses (
    id text primary key,
    space_key text not null references spaces(key) on delete cascade,
    key text not null,
    label text not null,
    color text not null default '#3B82F6',
    position integer not null default 100,
    sla_behavior text not null default 'none' check (sla_behavior in ('none', 'active', 'paused', 'review', 'completed')),
    requires_note boolean not null default false,
    wip_limit integer not null default 0,
    unique (space_key, key)
);

create index if not exists space_statuses_space_pos_idx on space_statuses (space_key, position);

-- 7. No-Code Priority Definitions per Space (3 Default Priorities, editable & deletable)
create table if not exists space_priorities (
    id text primary key,
    space_key text not null references spaces(key) on delete cascade,
    key text not null,
    label text not null,
    color text not null default '#3B82F6',
    position integer not null default 100,
    unique (space_key, key)
);

create index if not exists space_priorities_space_pos_idx on space_priorities (space_key, position);

-- 8. No-Code Custom Field Definitions per Space
create table if not exists custom_field_defs (
    id text primary key,
    space_key text not null references spaces(key) on delete cascade,
    field_key text not null,
    label text not null,
    field_type text not null check (field_type in ('text', 'number', 'enum', 'date', 'boolean')),
    required boolean not null default false,
    options jsonb not null default '[]'::jsonb,
    position integer not null default 100,
    show_in_grid boolean not null default true,
    show_in_ticket boolean not null default true,
    unique (space_key, field_key)
);

create index if not exists custom_field_defs_space_pos_idx on custom_field_defs (space_key, position);

-- 9. Work Items (3-Level Self-Referencing Hierarchy: Epic -> Task/Story/Bug -> Sub-task)
-- Note: priority has NO fixed CHECK constraint so each space can define custom No-Code priorities.
create table if not exists work_items (
    id text primary key,
    space_key text not null references spaces(key) on delete cascade,
    code text not null unique,
    parent_id text references work_items(id) on delete set null,
    level integer not null default 0 check (level between 0 and 2),
    item_type text not null check (item_type in ('Epic', 'Task', 'Story', 'Bug', 'Sub-task')),
    title text not null,
    description text not null default '',
    area text not null default 'Dados & IA',
    assignee_id text references users(id) on delete set null,
    status text not null default 'BACKLOG',
    priority text not null default 'medium',
    lexorank double precision not null default 1000.0,
    start_date text not null default '',
    due_date text not null default '',
    estimated_hours double precision not null default 0.0,
    direct_hours double precision not null default 0.0,
    sla_target_hours double precision not null default 24.0,
    active_business_mins integer not null default 0,
    blocked_business_mins integer not null default 0,
    status_changed_at timestamptz not null default now(),
    blocked_reason text not null default '',
    custom_values jsonb not null default '{}'::jsonb,
    dependencies jsonb not null default '[]'::jsonb,
    archived_at timestamptz,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

-- Drop legacy fixed priority check constraint if upgrading an existing Postgres instance
alter table work_items drop constraint if exists work_items_priority_check;

create index if not exists work_items_space_rank_idx on work_items (space_key, lexorank) where archived_at is null;
create index if not exists work_items_parent_id_idx on work_items (parent_id) where archived_at is null;
create index if not exists work_items_assignee_id_idx on work_items (assignee_id) where archived_at is null;
create index if not exists work_items_space_status_idx on work_items (space_key, status) where archived_at is null;
create index if not exists work_items_space_priority_idx on work_items (space_key, priority) where archived_at is null;
create index if not exists work_items_custom_values_gin on work_items using gin (custom_values);
create index if not exists work_items_dependencies_gin on work_items using gin (dependencies);

-- 10. Ticket Comments
create table if not exists item_comments (
    id text primary key,
    item_id text not null references work_items(id) on delete cascade,
    author_id text not null references users(id),
    body text not null,
    created_at timestamptz not null default now()
);

create index if not exists item_comments_item_id_idx on item_comments (item_id, created_at asc);
create index if not exists item_comments_author_id_idx on item_comments (author_id);

-- 11. Issue Activity Ledger (Immutable Source for N0 Business SLA & PermaTrack Extraction)
create table if not exists issue_activity_ledger (
    id text primary key,
    space_key text not null references spaces(key) on delete cascade,
    item_id text not null references work_items(id) on delete cascade,
    actor_id text not null references users(id),
    event_type text not null,
    field_name text not null default '',
    from_value text not null default '',
    to_value text not null default '',
    note text not null default '',
    payload jsonb not null default '{}'::jsonb,
    created_at timestamptz not null default now()
);

create index if not exists ledger_item_created_idx on issue_activity_ledger (item_id, created_at asc);
create index if not exists ledger_space_created_idx on issue_activity_ledger (space_key, created_at desc);
create index if not exists ledger_actor_created_idx on issue_activity_ledger (actor_id, created_at desc);
create index if not exists ledger_payload_gin on issue_activity_ledger using gin (payload);

-- 12. PermaTrack Worklogs (AI Drafts + User Confirmation + Space Admin Approval)
create table if not exists permatrack_worklogs (
    id text primary key,
    space_key text not null references spaces(key) on delete cascade,
    item_id text not null references work_items(id) on delete cascade,
    assignee_id text not null references users(id),
    work_date text not null,
    active_business_mins integer not null default 0,
    blocked_business_mins integer not null default 0,
    suggested_hours double precision not null default 0.0,
    allocated_hours double precision not null default 0.0,
    applied_hours double precision not null default 0.0,
    sla_status text not null default 'on_track',
    ai_justification text not null default '',
    final_justification text not null default '',
    approval_status text not null default 'draft' check (approval_status in ('draft', 'confirmed_by_user', 'approved_by_manager')),
    approved_by text references users(id) on delete set null,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    unique (item_id, assignee_id, work_date)
);

create index if not exists worklogs_space_date_idx on permatrack_worklogs (space_key, work_date desc);
create index if not exists worklogs_assignee_date_idx on permatrack_worklogs (assignee_id, work_date desc);
create index if not exists worklogs_item_id_idx on permatrack_worklogs (item_id);
create index if not exists worklogs_approved_by_idx on permatrack_worklogs (approved_by);
create index if not exists users_area_idx on users (area);

-- 13. Organizational Areas / Sectors (Single Sector per Collaborator)
create table if not exists org_areas (
    id text primary key,
    name text not null unique,
    description text not null default '',
    color text not null default '#6467C1',
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create index if not exists org_areas_name_lower_idx on org_areas (lower(name));

-- 14. Multidisciplinary Groups (Cross-Area Collaborator Selection, e.g. Campanha XPTO)
create table if not exists org_groups (
    id text primary key,
    name text not null unique,
    slug text not null unique,
    description text not null default '',
    color text not null default '#6467C1',
    created_by text not null default '',
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create index if not exists org_groups_name_lower_idx on org_groups (lower(name));

create table if not exists org_group_members (
    group_id text not null references org_groups(id) on delete cascade,
    user_id text not null references users(id) on delete cascade,
    added_by text not null default '',
    added_at timestamptz not null default now(),
    primary key (group_id, user_id)
);

create index if not exists org_group_members_user_id_idx on org_group_members (user_id);

-- 15. Work Item Attachments (v4.2)
create table if not exists work_item_attachments (
    id text primary key,
    item_id text not null references work_items(id) on delete cascade,
    space_key text not null,
    filename text not null,
    content_type text not null default 'application/octet-stream',
    size_bytes bigint not null default 0,
    data bytea not null,
    uploaded_by_id text not null default '',
    uploaded_by_name text not null default '',
    created_at timestamptz not null default now()
);

create index if not exists work_item_attachments_item_idx on work_item_attachments (item_id, created_at desc);

-- 16. Space Workflow Rules (v4.2)
create table if not exists space_workflow_rules (
    space_key text primary key references spaces(key) on delete cascade,
    require_assignee_on_active boolean not null default false,
    require_note_on_blocked boolean not null default true,
    enforce_wip_limit boolean not null default false,
    updated_at timestamptz not null default now()
);

commit;
