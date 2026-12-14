import type {
  AuditEntry,
  Comment,
  CustomFieldDef,
  LedgerEvent,
  OverviewResponse,
  PermaTrackWorklog,
  PriorityDef,
  Space,
  SpaceMember,
  StatusDef,
  User,
  WorkItem,
} from '../types/contract';

export const FALLBACK_USERS: User[] = [
  { id: 'usr_vp', name: 'Vinicius Pinheiro', email: 'vinicius.pinheiro@grupopermaneo.com.br', initials: 'VP', area: 'Dados & IA', role: 'admin', active: true, is_main_admin: true },
  { id: 'usr_gp', name: 'Guilherme Pandur', email: 'guilherme.pandur@grupopermaneo.com.br', initials: 'GP', area: 'Governança Dados', role: 'admin', active: true, is_main_admin: true },
  { id: 'usr_cb', name: 'Claudio Brum', email: 'claudio.brum@grupopermaneo.com.br', initials: 'CB', area: 'Dados & IA', role: 'manager', active: true, is_main_admin: false },
  { id: 'usr_vn', name: 'Vinicius Nascimento', email: 'vinicius.nascimento@grupopermaneo.com.br', initials: 'VN', area: 'Dados & IA', role: 'edit', active: true, is_main_admin: false },
  { id: 'usr_la', name: 'Lucas Abraão', email: 'lucas.abraao@grupopermaneo.com.br', initials: 'LA', area: 'Dados & IA', role: 'edit', active: true, is_main_admin: false },
  { id: 'usr_ls', name: 'Lucas Pedroso da Silva', email: 'lucas.silva@grupopermaneo.com.br', initials: 'LS', area: 'Dados & IA', role: 'edit', active: true, is_main_admin: false },
  { id: 'usr_ip', name: 'Isabela Portella', email: 'isabela.portella@grupopermaneo.com.br', initials: 'IP', area: 'Dados & IA', role: 'edit', active: true, is_main_admin: false },
  { id: 'usr_yr', name: 'Yuri Nogueira', email: 'yuri.nogueira@grupopermaneo.com.br', initials: 'YN', area: 'Dados & IA', role: 'edit', active: true, is_main_admin: false },
  { id: 'usr_vw', name: 'Victoria Vasconcelos', email: 'victoria.vasconcelos@grupopermaneo.com.br', initials: 'VV', area: 'Comercial', role: 'viewer', active: true, is_main_admin: false },
  { id: 'usr_land', name: 'Larissa Andrade', email: 'larissa.andrade@grupopermaneo.com.br', initials: 'LA', area: 'Comercial', role: 'viewer', active: true, is_main_admin: false },
];

export const FALLBACK_SPACES: Space[] = [
  { id: 'sp_pdti', key: 'PDTI', name: 'Permadata - Plataforma de Dados V.2', description: 'Engenharia de Dados, dbt Gold, Governança LGPD e IAOps', my_role: 'main_admin', co_owners: ['claudio.brum@grupopermaneo.com.br'] },
  { id: 'sp_pli', key: 'PLI', name: 'Permaneo · Substituição Atlassian & Looker', description: 'Unificação PermaPlan + PermaTrack + Dashboards', my_role: 'main_admin', co_owners: [] },
  { id: 'sp_pti', key: 'PTI', name: 'Permatech · Sistemas Core & Integrações', description: 'APIs transacionais, automação comercial e sustentação', my_role: 'main_admin', co_owners: [] },
];

export const FALLBACK_STATUSES: StatusDef[] = [
  { id: 'st_backlog', key: 'BACKLOG', label: 'Backlog', color: '#FFFFFF', position: 100, sla_behavior: 'none', requires_note: false, wip_limit: 0 },
  { id: 'st_analise', key: 'ANALISE', label: 'Análise', color: '#3B82F6', position: 200, sla_behavior: 'active', requires_note: false, wip_limit: 0 },
  { id: 'st_dev', key: 'DESENVOLVIMENTO', label: 'Desenvolvimento', color: '#EAB308', position: 300, sla_behavior: 'active', requires_note: false, wip_limit: 5 },
  { id: 'st_teste', key: 'TESTE', label: 'Teste', color: '#EA580C', position: 400, sla_behavior: 'review', requires_note: false, wip_limit: 0 },
  { id: 'st_homolog', key: 'HOMOLOGACAO', label: 'Homologação', color: '#EA580C', position: 500, sla_behavior: 'review', requires_note: false, wip_limit: 0 },
  { id: 'st_done', key: 'DONE', label: 'Concluído', color: '#22A06B', position: 600, sla_behavior: 'completed', requires_note: false, wip_limit: 0 },
  { id: 'st_blocked', key: 'BLOCKED', label: 'Block/Standby', color: '#DC4C4C', position: 700, sla_behavior: 'paused', requires_note: true, wip_limit: 0 },
];

export const FALLBACK_PRIORITIES: PriorityDef[] = [
  { id: 'pr_low', key: 'low', label: 'Baixa', color: '#64748B', position: 100 },
  { id: 'pr_medium', key: 'medium', label: 'Média', color: '#3B82F6', position: 200 },
  { id: 'pr_high', key: 'high', label: 'Alta', color: '#EA580C', position: 300 },
];

export const FALLBACK_SPACE_MEMBERS: SpaceMember[] = [
  { id: 'sm_cb', space_key: 'PDTI', user_email: 'claudio.brum@grupopermaneo.com.br', user_id: 'usr_cb', name: 'Claudio Brum', initials: 'CB', active: true, space_role: 'space_admin', granted_by: 'vinicius.pinheiro@grupopermaneo.com.br', created_at: '2026-12-08T09:00:00Z' },
  { id: 'sm_vn', space_key: 'PDTI', user_email: 'vinicius.nascimento@grupopermaneo.com.br', user_id: 'usr_vn', name: 'Vinicius Nascimento', initials: 'VN', active: true, space_role: 'editor', granted_by: 'vinicius.pinheiro@grupopermaneo.com.br', created_at: '2026-12-08T09:05:00Z' },
  { id: 'sm_ip', space_key: 'PDTI', user_email: 'isabela.portella@grupopermaneo.com.br', user_id: 'usr_ip', name: 'Isabela Portella', initials: 'IP', active: true, space_role: 'user', granted_by: 'claudio.brum@grupopermaneo.com.br', created_at: '2026-12-08T09:10:00Z' },
];

export const FALLBACK_CUSTOM_FIELDS: CustomFieldDef[] = [
  { id: 'cf_comp', field_key: 'componente', label: 'Componente', field_type: 'text', required: false, options: [], position: 100, show_in_grid: true, show_in_ticket: true },
  { id: 'cf_demanda', field_key: 'tipo_demanda', label: 'Tipo de Demanda', field_type: 'enum', required: false, options: ['Evolução', 'Governança', 'IAOps', 'Sustentação', 'Migração'], position: 200, show_in_grid: true, show_in_ticket: true },
  { id: 'cf_sp', field_key: 'story_points', label: 'Complexidade (SP)', field_type: 'number', required: false, options: [], position: 300, show_in_grid: true, show_in_ticket: true },
];

export const FALLBACK_FLAT_ITEMS: WorkItem[] = [
  {
    id: 'wi_101',
    space_key: 'PDTI',
    code: 'PDTI-101',
    parent_id: null,
    parent_code: '',
    parent_title: '',
    level: 0,
    item_type: 'Epic',
    title: 'E1 - Arquitetura Medallion & Governança LGPD Zero-PII',
    description: '## Objetivo\nConsolidar camadas Bronze, Silver e Gold no Permadata V.2 com mascaramento determinístico LGPD.\n\n- [x] Catálogo de dados auditado\n- [x] Paridade financeira BRL 100%\n- [ ] Validação final de SLA comercial',
    area: 'Governança Dados',
    assignee_id: 'usr_gp',
    assignee_name: 'Guilherme Pandur',
    assignee_initials: 'GP',
    status: 'DESENVOLVIMENTO',
    priority: 'high',
    lexorank: 100,
    start_date: '2026-12-01',
    due_date: '2026-12-18',
    created_at: '2026-11-28T10:00:00Z',
    updated_at: '2026-12-08T14:20:00Z',
    estimated_hours: 40,
    direct_hours: 0,
    allocated_hours: 22.5,
    sla_target_hours: 48,
    active_business_mins: 720,
    blocked_business_mins: 0,
    sla_status: 'on_track',
    blocked_reason: '',
    custom_values: { componente: 'dbt-gold', tipo_demanda: 'Governança', story_points: 13 },
    dependencies: [],
    progress_breakdown: { done_pct: 50, active_pct: 30, todo_pct: 20, children_count: 3 },
    children: [],
  },
  {
    id: 'wi_102',
    space_key: 'PDTI',
    code: 'PDTI-102',
    parent_id: 'wi_101',
    parent_code: 'PDTI-101',
    parent_title: 'E1 - Arquitetura Medallion & Governança LGPD Zero-PII',
    level: 1,
    item_type: 'Task',
    title: 'Pipeline incremental dbt Gold com blindagem de PII',
    description: 'Implementar modelos `mart_revenue_brl` sem colunas sensíveis.',
    area: 'Dados & IA',
    assignee_id: 'usr_vn',
    assignee_name: 'Vinicius Nascimento',
    assignee_initials: 'VN',
    status: 'DONE',
    priority: 'high',
    lexorank: 200,
    start_date: '2026-12-01',
    due_date: '2026-12-06',
    created_at: '2026-11-29T11:00:00Z',
    updated_at: '2026-12-06T17:30:00Z',
    estimated_hours: 16,
    direct_hours: 6.5,
    allocated_hours: 12.5,
    sla_target_hours: 24,
    active_business_mins: 540,
    blocked_business_mins: 0,
    sla_status: 'completed',
    blocked_reason: '',
    custom_values: { componente: 'dbt-gold', tipo_demanda: 'Evolução', story_points: 8 },
    dependencies: [],
    progress_breakdown: { done_pct: 100, active_pct: 0, todo_pct: 0, children_count: 1 },
    children: [],
  },
  {
    id: 'wi_103',
    space_key: 'PDTI',
    code: 'PDTI-103',
    parent_id: 'wi_102',
    parent_code: 'PDTI-102',
    parent_title: 'Pipeline incremental dbt Gold com blindagem de PII',
    level: 2,
    item_type: 'Sub-task',
    title: 'Testes automatizados de schema & assertions SQL D1–D7',
    description: 'Garantir zero regressão cambial PYG/COP/CLP.',
    area: 'Dados & IA',
    assignee_id: 'usr_la',
    assignee_name: 'Lucas Abraão',
    assignee_initials: 'LA',
    status: 'DONE',
    priority: 'medium',
    lexorank: 300,
    start_date: '2026-12-03',
    due_date: '2026-12-06',
    created_at: '2026-12-02T09:15:00Z',
    updated_at: '2026-12-06T16:00:00Z',
    estimated_hours: 6,
    direct_hours: 6.0,
    allocated_hours: 6.0,
    sla_target_hours: 16,
    active_business_mins: 360,
    blocked_business_mins: 0,
    sla_status: 'completed',
    blocked_reason: '',
    custom_values: { componente: 'sql-assertions', tipo_demanda: 'Governança', story_points: 3 },
    dependencies: [],
    progress_breakdown: { done_pct: 0, active_pct: 0, todo_pct: 0, children_count: 0 },
    children: [],
  },
  {
    id: 'wi_104',
    space_key: 'PDTI',
    code: 'PDTI-104',
    parent_id: 'wi_101',
    parent_code: 'PDTI-101',
    parent_title: 'E1 - Arquitetura Medallion & Governança LGPD Zero-PII',
    level: 1,
    item_type: 'Task',
    title: 'Homologação de permissões de acesso com diretoria comercial',
    description: 'Aguardando confirmação da matriz de centros de custo.',
    area: 'Sistemas',
    assignee_id: 'usr_ip',
    assignee_name: 'Isabela Portella',
    assignee_initials: 'IP',
    status: 'BLOCKED',
    priority: 'high',
    lexorank: 400,
    start_date: '2026-12-06',
    due_date: '2026-12-12',
    created_at: '2026-12-03T14:00:00Z',
    updated_at: '2026-12-08T11:10:00Z',
    estimated_hours: 12,
    direct_hours: 10.0,
    allocated_hours: 10.0,
    sla_target_hours: 24,
    active_business_mins: 420,
    blocked_business_mins: 180,
    sla_status: 'paused',
    blocked_reason: 'Aguardando validação final da tabela de centros de custo pelo time Comercial.',
    custom_values: { componente: 'rbac-gateway', tipo_demanda: 'Governança', story_points: 5 },
    dependencies: ['wi_102'],
    progress_breakdown: { done_pct: 0, active_pct: 0, todo_pct: 0, children_count: 0 },
    children: [],
  },
  {
    id: 'wi_246',
    space_key: 'PDTI',
    code: 'PDTI-246',
    parent_id: null,
    parent_code: '',
    parent_title: '',
    level: 0,
    item_type: 'Epic',
    title: 'E7 - Evolução com IA (PermaTrack & Copiloto Faithfulness N0)',
    description: '## Escopo IAOps\nExtração automática de horas úteis do Ledger + justificativas auditáveis sem alucinação.',
    area: 'Dados & IA',
    assignee_id: 'usr_vp',
    assignee_name: 'Vinicius Pinheiro',
    assignee_initials: 'VP',
    status: 'DESENVOLVIMENTO',
    priority: 'high',
    lexorank: 500,
    start_date: '2026-12-05',
    due_date: '2026-12-22',
    created_at: '2026-12-04T09:00:00Z',
    updated_at: '2026-12-08T16:45:00Z',
    estimated_hours: 32,
    direct_hours: 0,
    allocated_hours: 15.5,
    sla_target_hours: 40,
    active_business_mins: 520,
    blocked_business_mins: 0,
    sla_status: 'on_track',
    blocked_reason: '',
    custom_values: { componente: 'ia-permatrack', tipo_demanda: 'IAOps', story_points: 13 },
    dependencies: ['wi_101'],
    progress_breakdown: { done_pct: 40, active_pct: 40, todo_pct: 20, children_count: 2 },
    children: [],
  },
  {
    id: 'wi_247',
    space_key: 'PDTI',
    code: 'PDTI-247',
    parent_id: 'wi_246',
    parent_code: 'PDTI-246',
    parent_title: 'E7 - Evolução com IA (PermaTrack & Copiloto Faithfulness N0)',
    level: 1,
    item_type: 'Story',
    title: 'Motor determinístico N0 de SLA útil (09h–18h BRT) e pausa em BLOCKED',
    description: 'Cálculo exato em Go sem custo de tokens para alimentar o PermaTrack.',
    area: 'Dados & IA',
    assignee_id: 'usr_cb',
    assignee_name: 'Claudio Brum',
    assignee_initials: 'CB',
    status: 'HOMOLOGACAO',
    priority: 'high',
    lexorank: 600,
    start_date: '2026-12-06',
    due_date: '2026-12-14',
    created_at: '2026-12-05T10:30:00Z',
    updated_at: '2026-12-08T17:10:00Z',
    estimated_hours: 14,
    direct_hours: 9.5,
    allocated_hours: 9.5,
    sla_target_hours: 24,
    active_business_mins: 490,
    blocked_business_mins: 0,
    sla_status: 'at_risk',
    blocked_reason: '',
    custom_values: { componente: 'sla-engine-go', tipo_demanda: 'IAOps', story_points: 8 },
    dependencies: ['wi_104'],
    progress_breakdown: { done_pct: 0, active_pct: 0, todo_pct: 0, children_count: 0 },
    children: [],
  },
  {
    id: 'wi_248',
    space_key: 'PDTI',
    code: 'PDTI-248',
    parent_id: 'wi_246',
    parent_code: 'PDTI-246',
    parent_title: 'E7 - Evolução com IA (PermaTrack & Copiloto Faithfulness N0)',
    level: 1,
    item_type: 'Bug',
    title: 'Ajustar reconexão automática SSE em proxy Nginx sem buffering',
    description: 'Garantir atualização instantânea entre abas Kanban e Gantt.',
    area: 'Permatech',
    assignee_id: 'usr_yr',
    assignee_name: 'Yuri',
    assignee_initials: 'YR',
    status: 'BACKLOG',
    priority: 'medium',
    lexorank: 700,
    start_date: '2026-12-10',
    due_date: '2026-12-17',
    created_at: '2026-12-07T15:00:00Z',
    updated_at: '2026-12-08T15:20:00Z',
    estimated_hours: 8,
    direct_hours: 6.0,
    allocated_hours: 6.0,
    sla_target_hours: 16,
    active_business_mins: 180,
    blocked_business_mins: 0,
    sla_status: 'on_track',
    blocked_reason: '',
    custom_values: { componente: 'sse-hub', tipo_demanda: 'Sustentação', story_points: 3 },
    dependencies: ['wi_247'],
    progress_breakdown: { done_pct: 0, active_pct: 0, todo_pct: 0, children_count: 0 },
    children: [],
  },
];

const ACTIVE_STATUS_SET = new Set([
  'ANALISE',
  'DESENVOLVIMENTO',
  'TESTE',
  'HOMOLOGACAO',
  'IN_PROGRESS',
  'VALIDATION',
]);

export function buildTreeFromFlat(flat: WorkItem[]): WorkItem[] {
  const map = new Map<string, WorkItem>();
  flat.forEach((it) => {
    map.set(it.id, { ...it, children: [] });
  });
  const roots: WorkItem[] = [];
  map.forEach((node) => {
    if (node.parent_id && map.has(node.parent_id)) {
      const parent = map.get(node.parent_id)!;
      parent.children.push(node);
    } else {
      roots.push(node);
    }
  });

  const computeRollup = (node: WorkItem): number => {
    if (!node.children || node.children.length === 0) {
      node.allocated_hours = Number(node.direct_hours ?? node.allocated_hours ?? 0);
      return node.allocated_hours;
    }
    let sum = 0;
    let doneCount = 0;
    let activeCount = 0;
    node.children.forEach((ch) => {
      sum += computeRollup(ch);
      if (ch.status === 'DONE') doneCount += 1;
      else if (ACTIVE_STATUS_SET.has(ch.status)) activeCount += 1;
    });
    node.allocated_hours = Number(sum.toFixed(2));
    const total = node.children.length;
    const donePct = Math.round((doneCount / total) * 100);
    const activePct = Math.round((activeCount / total) * 100);
    node.progress_breakdown = {
      done_pct: donePct,
      active_pct: activePct,
      todo_pct: Math.max(0, 100 - donePct - activePct),
      children_count: total,
    };
    return node.allocated_hours;
  };

  roots.forEach(computeRollup);
  return roots;
}

export const FALLBACK_OVERVIEW: OverviewResponse = {
  kpis_7d: {
    completed_7d: 12,
    updated_7d: 28,
    created_7d: 9,
    due_next_7d: 7,
  },
  total_items: 7,
  by_status: [
    { key: 'DONE', label: 'Concluído', color: '#22A06B', count: 2 },
    { key: 'DESENVOLVIMENTO', label: 'Desenvolvimento', color: '#EAB308', count: 2 },
    { key: 'HOMOLOGACAO', label: 'Homologação', color: '#EA580C', count: 1 },
    { key: 'BACKLOG', label: 'Backlog', color: '#FFFFFF', count: 1 },
    { key: 'BLOCKED', label: 'Block/Standby', color: '#DC4C4C', count: 1 },
  ],
  by_type: [
    { type: 'Epic', count: 2 },
    { type: 'Task', count: 2 },
    { type: 'Story', count: 1 },
    { type: 'Sub-task', count: 1 },
    { type: 'Bug', count: 1 },
  ],
  by_assignee: [
    { assignee_id: 'usr_vn', name: 'Vinicius Nascimento', initials: 'VN', count: 1, allocated_hours: 6.5 },
    { assignee_id: 'usr_ip', name: 'Isabela Portella', initials: 'IP', count: 1, allocated_hours: 10.0 },
    { assignee_id: 'usr_cb', name: 'Claudio Brum', initials: 'CB', count: 1, allocated_hours: 9.5 },
    { assignee_id: 'usr_la', name: 'Lucas Abraão', initials: 'LA', count: 1, allocated_hours: 6.0 },
    { assignee_id: 'usr_yr', name: 'Yuri', initials: 'YR', count: 1, allocated_hours: 6.0 },
  ],
  sla_summary: {
    on_track_count: 5,
    at_risk_count: 1,
    breached_count: 1,
    compliance_pct: 85.7,
    avg_active_hours: 7.4,
    avg_blocked_hours: 1.8,
  },
  hours_by_area: [
    { area: 'Dados & IA', hours: 22.0 },
    { area: 'Sistemas', hours: 10.0 },
    { area: 'Permatech', hours: 6.0 },
  ],
  widget_order: ['kpis_7d', 'donuts_row', 'sla_health', 'hours_allocation'],
};

export const FALLBACK_WORKLOGS: PermaTrackWorklog[] = [
  {
    id: 'wl_1',
    space_key: 'PDTI',
    item_id: 'wi_247',
    item_code: 'PDTI-247',
    item_title: 'Motor determinístico N0 de SLA útil (09h–18h BRT) e pausa em BLOCKED',
    assignee_id: 'usr_cb',
    assignee_name: 'Claudio Brum',
    assignee_initials: 'CB',
    work_date: '2026-12-08',
    suggested_hours: 4.5,
    allocated_hours: 4.5,
    active_business_mins: 270,
    blocked_business_mins: 0,
    sla_status: 'on_track',
    ai_justification: 'Extração N0 do Ledger: card permaneceu 4h30 em Desenvolvimento no expediente 09h-18h BRT e avançou para Homologação com suíte SQL/Go aprovada.',
    final_justification: 'Extração N0 do Ledger: card permaneceu 4h30 em Desenvolvimento no expediente 09h-18h BRT e avançou para Homologação com suíte SQL/Go aprovada.',
    approval_status: 'draft',
    faithfulness_score: 0.99,
  },
  {
    id: 'wl_2',
    space_key: 'PDTI',
    item_id: 'wi_104',
    item_code: 'PDTI-104',
    item_title: 'Homologação de permissões de acesso com diretoria comercial',
    assignee_id: 'usr_ip',
    assignee_name: 'Isabela Portella',
    assignee_initials: 'IP',
    work_date: '2026-12-08',
    suggested_hours: 3.5,
    allocated_hours: 3.5,
    active_business_mins: 210,
    blocked_business_mins: 180,
    sla_status: 'paused',
    ai_justification: 'Atuação técnica de 3h30 antes da transição para BLOCKED (relógio de SLA pausado aguardando matriz de centros de custo comercial).',
    final_justification: 'Atuação técnica de 3h30 antes da transição para BLOCKED (relógio de SLA pausado aguardando matriz de centros de custo comercial).',
    approval_status: 'confirmed_by_user',
    faithfulness_score: 0.98,
  },
];

export const FALLBACK_COMMENTS: Record<string, Comment[]> = {
  wi_104: [
    {
      id: 'cm_1',
      item_id: 'wi_104',
      author_id: 'usr_ip',
      author_name: 'Isabela Portella',
      author_initials: 'IP',
      body: 'Movido para **BLOCKED** até recebimento da planilha consolidada do Comercial. Relógio de SLA pausado automaticamente.',
      created_at: '2026-12-08T11:10:00Z',
    },
  ],
};

export const FALLBACK_LEDGER: Record<string, LedgerEvent[]> = {
  wi_104: [
    {
      id: 'lg_1',
      item_id: 'wi_104',
      actor_name: 'Isabela Portella',
      actor_initials: 'IP',
      event_type: 'status_changed',
      field_name: 'status',
      old_value: 'DESENVOLVIMENTO',
      new_value: 'BLOCKED',
      note: 'Aguardando validação final da tabela de centros de custo pelo time Comercial.',
      created_at: '2026-12-08T11:10:00Z',
    },
  ],
};

export const FALLBACK_AUDIT: AuditEntry[] = [
  {
    id: 'aud_1',
    actor_name: 'Vinicius Pinheiro',
    action: 'SEED_IAM_V2_INIT',
    target: 'Equipe Grupo Permaneo',
    details: 'Main Admins Globais (Vinicius & Guilherme) e isolamento por espaço sincronizados',
    created_at: '2026-12-08T09:00:00Z',
  },
];
