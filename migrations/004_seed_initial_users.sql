-- =============================================================================
-- PermaPlan + PermaTrack (SYS-PLAN-SYS-TRACK)
-- Migration 004: Carga Inicial de Usuarios Oficiais, Areas e Espacos Base
--                (Idempotente, sem tickets demo ficticios)
-- =============================================================================

set local lock_timeout = '5s';

-- 1. Areas organizacionais base
insert into public.org_areas (id, name, description, color) values
    ('area_dados_ia', 'Dados & IA', 'Engenharia de Dados, Analytics e IA', '#6467C1'),
    ('area_gov_dados', 'Governança Dados', 'Governança, Qualidade e Arquitetura de Dados', '#0EA5E9'),
    ('area_comercial', 'Comercial', 'Operações e Estratégia Comercial', '#10B981'),
    ('area_compras', 'Compras', 'Suprimentos e Gestão de Fornecedores', '#F59E0B'),
    ('area_gpp', 'GPP', 'Gestão de Produtos e Projetos', '#8B5CF6'),
    ('area_crm', 'CRM', 'Relacionamento e Retenção de Clientes', '#EC4899')
on conflict (name) do nothing;

-- 2. Carga inicial dos 17 colaboradores oficiais da Permaneo
insert into public.users (id, name, email, initials, area, role, active, password_hash, avatar_url) values
    ('usr_vp',   'Vinicius Pinheiro',      'vinicius.pinheiro@grupopermaneo.com.br',   'VP', 'Dados & IA',       'admin',   true, '', ''),
    ('usr_gp',   'Guilherme Pandur',       'guilherme.pandur@grupopermaneo.com.br',    'GP', 'Governança Dados', 'admin',   true, '', ''),
    ('usr_cb',   'Claudio Brum',           'claudio.brum@grupopermaneo.com.br',        'CB', 'Dados & IA',       'manager', true, '', ''),
    ('usr_vn',   'Vinicius Nascimento',    'vinicius.nascimento@grupopermaneo.com.br', 'VN', 'Dados & IA',       'edit',    true, '', ''),
    ('usr_la',   'Lucas Abraão',           'lucas.abraao@grupopermaneo.com.br',        'LA', 'Dados & IA',       'edit',    true, '', ''),
    ('usr_ls',   'Lucas Pedroso da Silva', 'lucas.silva@grupopermaneo.com.br',         'LS', 'Dados & IA',       'edit',    true, '', ''),
    ('usr_ip',   'Isabela Portella',       'isabela.portella@grupopermaneo.com.br',    'IP', 'Dados & IA',       'edit',    true, '', ''),
    ('usr_yr',   'Yuri Nogueira',          'yuri.nogueira@grupopermaneo.com.br',       'YN', 'Dados & IA',       'edit',    true, '', ''),
    ('usr_vw',   'Victoria Vasconcelos',   'victoria.vasconcelos@grupopermaneo.com.br','VV', 'Comercial',        'viewer',  true, '', ''),
    ('usr_land', 'Larissa Andrade',        'larissa.andrade@grupopermaneo.com.br',     'LA', 'Comercial',        'viewer',  true, '', ''),
    ('usr_lm',   'Larissa Moura',          'larissa.moura@grupopermaneo.com.br',       'LM', 'Compras',          'viewer',  true, '', ''),
    ('usr_vm',   'Vinicius Mocelin',       'vinicius.mocelin@grupopermaneo.com.br',    'VM', 'Compras',          'viewer',  true, '', ''),
    ('usr_fs',   'Felipe Sousa',           'felipe.sousa@grupopermaneo.com.br',        'FS', 'GPP',              'viewer',  true, '', ''),
    ('usr_fb',   'Fernando Braga',         'fernando.braga@grupopermaneo.com.br',      'FB', 'GPP',              'viewer',  true, '', ''),
    ('usr_ms',   'Myllena Silva',          'myllena.silva@grupopermaneo.com.br',       'MS', 'CRM',              'viewer',  true, '', ''),
    ('usr_cm',   'Caroline Macedo',        'caroline.macedo@grupopermaneo.com.br',     'CM', 'CRM',              'viewer',  true, '', ''),
    ('usr_ra',   'Raquel Albergaria',      'raquel.albergaria@grupopermaneo.com.br',   'RA', 'CRM',              'viewer',  true, '', '')
on conflict (email) do nothing;

-- 3. Espacos iniciais oficiais (PDTI, PLI, PTI) — sem work_items demo
insert into public.spaces (id, key, name, description, next_seq, widget_order) values
    ('sp_pdti', 'PDTI', 'Permadata - Plataforma de Dados V.2', 'Lakehouse Medallion, Governança dbt, Linhagem Semântica e Agentes IAOps', 1, '["kpis_7d","donuts_row","sla_health","hours_allocation"]'::jsonb),
    ('sp_pli',  'PLI',  'Permaneo Lab & Inovação Comercial',   'Produtos Digitais B2B, Simulador Comercial, Integrações CRM/ERP e Automação', 1, '["kpis_7d","donuts_row","sla_health","hours_allocation"]'::jsonb),
    ('sp_pti',  'PTI',  'Permatech - Infraestrutura & Segurança', 'Sustentação Cloud, Redes Zero-Trust, Observabilidade SRE e Governança de Segredos', 1, '["kpis_7d","donuts_row","sla_health","hours_allocation"]'::jsonb)
on conflict (key) do nothing;

-- 4. Membros iniciais do espaco PDTI
insert into public.space_memberships (id, space_key, user_email, space_role, granted_by) values
    ('sm_pdti_cb', 'PDTI', 'claudio.brum@grupopermaneo.com.br',        'space_admin', 'vinicius.pinheiro@grupopermaneo.com.br'),
    ('sm_pdti_la', 'PDTI', 'lucas.abraao@grupopermaneo.com.br',        'editor',      'vinicius.pinheiro@grupopermaneo.com.br'),
    ('sm_pdti_ls', 'PDTI', 'lucas.silva@grupopermaneo.com.br',         'user',        'vinicius.pinheiro@grupopermaneo.com.br'),
    ('sm_pdti_vn', 'PDTI', 'vinicius.nascimento@grupopermaneo.com.br', 'user',        'vinicius.pinheiro@grupopermaneo.com.br'),
    ('sm_pdti_ip', 'PDTI', 'isabela.portella@grupopermaneo.com.br',    'user',        'vinicius.pinheiro@grupopermaneo.com.br'),
    ('sm_pdti_yr', 'PDTI', 'yuri.nogueira@grupopermaneo.com.br',       'user',        'vinicius.pinheiro@grupopermaneo.com.br')
on conflict (space_key, user_email) do nothing;

-- 5. Status e prioridades padrao para os 3 espacos
insert into public.space_statuses (id, space_key, key, label, color, position, sla_behavior, requires_note, wip_limit)
select
    'st_' || lower(st.key) || '_' || lower(sp.key),
    sp.key,
    st.key,
    st.label,
    st.color,
    st.position,
    st.sla_behavior,
    st.requires_note,
    0
from (values ('PDTI'), ('PLI'), ('PTI')) as sp(key)
cross join (values
    ('BACKLOG',      'Backlog',          '#94A3B8', 100, 'none',      false),
    ('ANALISE',      'Análise',          '#3B82F6', 200, 'active',    false),
    ('IN_PROGRESS',  'Desenvolvimento',  '#6366F1', 300, 'active',    false),
    ('BLOCKED',      'Impedido',         '#EF4444', 400, 'paused',    true),
    ('REVIEW',       'Revisão / QA',     '#F59E0B', 500, 'review',    false),
    ('DONE',         'Concluído',        '#10B981', 600, 'completed', false),
    ('CANCELLED',    'Cancelado',        '#64748B', 700, 'completed', false)
) as st(key, label, color, position, sla_behavior, requires_note)
on conflict (space_key, key) do nothing;

insert into public.space_priorities (id, space_key, key, label, color, position)
select
    'pr_' || lower(pr.key) || '_' || lower(sp.key),
    sp.key,
    pr.key,
    pr.label,
    pr.color,
    pr.position
from (values ('PDTI'), ('PLI'), ('PTI')) as sp(key)
cross join (values
    ('high',   'Alta',  '#EF4444', 100),
    ('medium', 'Média', '#F59E0B', 200),
    ('low',    'Baixa', '#10B981', 300)
) as pr(key, label, color, position)
on conflict (space_key, key) do nothing;
