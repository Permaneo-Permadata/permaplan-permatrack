-- =============================================================================
-- PermaPlan + PermaTrack (SYS-PLAN-SYS-TRACK)
-- Migration 003: SSO Replay-Guard (@permaneo-backoffice/sso-sdk),
--                Centralized Audit Log (ADR-0010) & Access Requests
-- =============================================================================

set local lock_timeout = '5s';

-- -----------------------------------------------------------------------------
-- 1. Replay-Guard (receita oficial @permaneo-backoffice/sso-sdk/sql)
-- -----------------------------------------------------------------------------
create table if not exists public.replay_guard (
    jti uuid primary key,
    consumido_em timestamptz not null default now(),
    expira_em timestamptz not null
);

create index if not exists replay_guard_expira_em_idx
    on public.replay_guard (expira_em);

alter table public.replay_guard enable row level security;
revoke all on table public.replay_guard from public;

create or replace function public.consumir_jti(
    p_jti uuid,
    p_expira_em timestamptz default null
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
    inseridos integer;
begin
    insert into public.replay_guard (jti, expira_em)
    values (p_jti, coalesce(p_expira_em, now()) + interval '10 minutes')
    on conflict (jti) do nothing;
    get diagnostics inseridos = row_count;
    return inseridos;
end;
$$;

revoke execute on function public.consumir_jti(
    uuid,
    timestamptz
) from public;

create or replace function public.limpar_replay_guard()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
    removidos integer;
begin
    delete from public.replay_guard where expira_em < now();
    get diagnostics removidos = row_count;
    return removidos;
end;
$$;

revoke execute on function public.limpar_replay_guard() from public;

do $$
begin
    if exists (select 1 from pg_extension where extname = 'pg_cron') then
        perform cron.schedule(
            'limpar-replay-guard-public',
            '*/15 * * * *',
            'select public.limpar_replay_guard()'
        );
    end if;
end $$;

-- -----------------------------------------------------------------------------
-- 2. Audit Log Centralizado (ADR-0010) — escrita exclusivamente via security definer
-- -----------------------------------------------------------------------------
create table if not exists public.audit_log (
    id uuid primary key default gen_random_uuid(),
    table_name text not null,
    record_id text not null,
    action text not null,
    old_data jsonb,
    new_data jsonb not null default '{}'::jsonb,
    changed_by text,
    trace_id char(32),
    created_at timestamptz not null default now()
);

create index if not exists audit_log_table_created_idx
    on public.audit_log (table_name, created_at desc);
create index if not exists audit_log_record_id_idx
    on public.audit_log (record_id);
create index if not exists audit_log_trace_id_idx
    on public.audit_log (trace_id) where trace_id is not null;

alter table public.audit_log enable row level security;
revoke all on table public.audit_log from public;

create or replace function public.registrar_sso_login(
    p_jti uuid default null,
    p_desfecho text default 'aceito',
    p_email text default null,
    p_tid text default null,
    p_codigo_erro text default null
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_tid char(32);
begin
    -- Valida formato W3C trace id (32 hex minusculos e nao todo zero)
    if p_tid is not null
       and p_tid ~ '^[0-9a-f]{32}$'
       and p_tid <> '00000000000000000000000000000000' then
        v_tid := p_tid;
    else
        v_tid := null;
    end if;

    insert into public.audit_log (
        table_name,
        record_id,
        action,
        old_data,
        new_data,
        changed_by,
        trace_id
    )
    values (
        'sso_login',
        coalesce(p_jti::text, 'sem-jti'),
        coalesce(nullif(trim(p_desfecho), ''), 'desconhecido'),
        null,
        jsonb_strip_nulls(
            jsonb_build_object(
                'email', nullif(lower(trim(coalesce(p_email, ''))), ''),
                'desfecho', coalesce(nullif(trim(p_desfecho), ''), 'desconhecido'),
                'jti', p_jti::text,
                'tid', v_tid,
                'codigo_erro', nullif(trim(coalesce(p_codigo_erro, '')), '')
            )
        ),
        nullif(lower(trim(coalesce(p_email, ''))), ''),
        v_tid
    );

    return true;
end;
$$;

revoke execute on function public.registrar_sso_login(
    uuid,
    text,
    text,
    text,
    text
) from public;

-- -----------------------------------------------------------------------------
-- 3. Solicitacoes de Acesso (integracao com Portal /api/sso/acessos)
-- -----------------------------------------------------------------------------
create table if not exists public.solicitacoes_acesso (
    id uuid primary key default gen_random_uuid(),
    email text not null,
    nome text not null default '',
    justificativa text not null default '',
    status text not null default 'pendente'
        check (status in ('pendente', 'aprovada', 'recusada')),
    perfil_aprovado text,
    decidido_por_email text,
    motivo_recusa text not null default '',
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create index if not exists solicitacoes_acesso_email_created_idx
    on public.solicitacoes_acesso (lower(email), created_at desc);
create index if not exists solicitacoes_acesso_pendentes_idx
    on public.solicitacoes_acesso (created_at desc) where status = 'pendente';

alter table public.solicitacoes_acesso enable row level security;
revoke all on table public.solicitacoes_acesso from public;

-- -----------------------------------------------------------------------------
-- 4. Revogacoes nominais Supabase (anon, authenticated) e grants ao service_role
-- -----------------------------------------------------------------------------
do $$
begin
    if exists (select 1 from pg_roles where rolname = 'anon') then
        execute 'revoke all on table public.replay_guard, public.audit_log, public.solicitacoes_acesso from anon';
        execute 'revoke execute on function public.consumir_jti(uuid, timestamptz) from anon';
        execute 'revoke execute on function public.limpar_replay_guard() from anon';
        execute 'revoke execute on function public.registrar_sso_login(uuid, text, text, text, text) from anon';
    end if;

    if exists (select 1 from pg_roles where rolname = 'authenticated') then
        execute 'revoke all on table public.replay_guard, public.audit_log, public.solicitacoes_acesso from authenticated';
        execute 'revoke execute on function public.consumir_jti(uuid, timestamptz) from authenticated';
        execute 'revoke execute on function public.limpar_replay_guard() from authenticated';
        execute 'revoke execute on function public.registrar_sso_login(uuid, text, text, text, text) from authenticated';
    end if;

    if exists (select 1 from pg_roles where rolname = 'service_role') then
        -- replay_guard e audit_log NAO recebem grant direto na tabela; apenas execute nas funcoes security definer
        execute 'revoke all on table public.replay_guard, public.audit_log from service_role';
        execute 'grant execute on function public.consumir_jti(uuid, timestamptz) to service_role';
        execute 'grant execute on function public.limpar_replay_guard() to service_role';
        execute 'grant execute on function public.registrar_sso_login(uuid, text, text, text, text) to service_role';
        execute 'grant select, insert, update on table public.solicitacoes_acesso to service_role';
    end if;
end $$;
