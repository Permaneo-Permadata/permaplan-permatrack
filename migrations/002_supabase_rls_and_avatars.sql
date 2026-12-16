-- =============================================================================
-- PermaPlan + PermaTrack (SYS-PLAN-SYS-TRACK)
-- Migration 002: Supabase RLS Hardening + Google Avatar Support
-- =============================================================================

set local lock_timeout = '5s';

-- 1. Coluna para foto do Google (avatar_url) nos colaboradores
alter table public.users
    add column if not exists avatar_url text not null default '';

-- 2. Defesa em profundidade (Supabase PostgREST):
--    Habilita RLS em todas as tabelas de negocio e revoga acesso direto de anon/authenticated.
--    O acesso ao banco ocorre exclusivamente pelo backend (Go API via Postgres pooler e
--    Thin BFF Node via service_role/funcoes security definer).
alter table public.users enable row level security;
alter table public.sessions enable row level security;
alter table public.rbac_audit_log enable row level security;
alter table public.spaces enable row level security;
alter table public.space_memberships enable row level security;
alter table public.space_statuses enable row level security;
alter table public.space_priorities enable row level security;
alter table public.custom_field_defs enable row level security;
alter table public.work_items enable row level security;
alter table public.item_comments enable row level security;
alter table public.issue_activity_ledger enable row level security;
alter table public.permatrack_worklogs enable row level security;
alter table public.org_areas enable row level security;
alter table public.org_groups enable row level security;
alter table public.org_group_members enable row level security;

revoke all on table
    public.users,
    public.sessions,
    public.rbac_audit_log,
    public.spaces,
    public.space_memberships,
    public.space_statuses,
    public.space_priorities,
    public.custom_field_defs,
    public.work_items,
    public.item_comments,
    public.issue_activity_ledger,
    public.permatrack_worklogs,
    public.org_areas,
    public.org_groups,
    public.org_group_members
from public;

do $$
begin
    if exists (select 1 from pg_roles where rolname = 'anon') then
        execute 'revoke all on table
            public.users,
            public.sessions,
            public.rbac_audit_log,
            public.spaces,
            public.space_memberships,
            public.space_statuses,
            public.space_priorities,
            public.custom_field_defs,
            public.work_items,
            public.item_comments,
            public.issue_activity_ledger,
            public.permatrack_worklogs,
            public.org_areas,
            public.org_groups,
            public.org_group_members
        from anon';
    end if;

    if exists (select 1 from pg_roles where rolname = 'authenticated') then
        execute 'revoke all on table
            public.users,
            public.sessions,
            public.rbac_audit_log,
            public.spaces,
            public.space_memberships,
            public.space_statuses,
            public.space_priorities,
            public.custom_field_defs,
            public.work_items,
            public.item_comments,
            public.issue_activity_ledger,
            public.permatrack_worklogs,
            public.org_areas,
            public.org_groups,
            public.org_group_members
        from authenticated';
    end if;

    -- Grants estritos ao service_role para as tabelas que o Thin BFF Node precisa ler/gravar
    -- (provisionamento, sessoes e auditoria RBAC de aprovacao de acesso).
    if exists (select 1 from pg_roles where rolname = 'service_role') then
        execute 'grant select, insert, update on table public.users to service_role';
        execute 'grant select, insert, delete on table public.sessions to service_role';
        execute 'grant select, insert on table public.rbac_audit_log to service_role';
    end if;
end $$;
