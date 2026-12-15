import type {
  ItemType,
  Priority,
  PriorityDef,
  Space,
  SpaceRole,
  SpaceSchema,
  StatusDef,
  User,
  WorkItem,
} from '../types/contract';

/**
 * Paleta Institucional Oficial Grupo Permaneo + Esteira de 7 Status (Zero Neon)
 * Identidade oficial: Deep Navy #051235 + Periwinkle Indigo #6467C1
 */
export const PERMANEO_PASTEL_PALETTE = [
  '#FFFFFF', // Branco / Transparente (Backlog)
  '#3B82F6', // Azul Semântico (Análise)
  '#EAB308', // Amarelo Semântico (Desenvolvimento)
  '#EA580C', // Laranja Semântico (Teste / Homologação)
  '#22A06B', // Verde Semântico (Concluído)
  '#DC4C4C', // Vermelho Semântico (Block / Standby)
  '#6467C1', // Índigo Institucional Grupo Permaneo
  '#475569', // Slate Executivo
];

export const STATUS_COLOR_OPTIONS: { hex: string; label: string }[] = [
  { hex: '#FFFFFF', label: 'Branco / Transparente (Backlog)' },
  { hex: '#3B82F6', label: 'Azul (Análise)' },
  { hex: '#EAB308', label: 'Amarelo (Desenvolvimento)' },
  { hex: '#EA580C', label: 'Laranja (Teste / Homologação)' },
  { hex: '#22A06B', label: 'Verde (Concluído)' },
  { hex: '#DC4C4C', label: 'Vermelho (Block / Standby)' },
  { hex: '#6467C1', label: 'Índigo Grupo Permaneo' },
  { hex: '#475569', label: 'Slate Executivo' },
];

export const PRIORITY_COLOR_OPTIONS: { hex: string; label: string }[] = [
  { hex: '#64748B', label: 'Slate (Baixa)' },
  { hex: '#3B82F6', label: 'Azul (Média)' },
  { hex: '#EA580C', label: 'Laranja (Alta)' },
  { hex: '#DC4C4C', label: 'Vermelho (Urgente)' },
  { hex: '#EAB308', label: 'Amarelo (Atenção)' },
  { hex: '#6467C1', label: 'Índigo Permaneo' },
  { hex: '#22A06B', label: 'Verde' },
];

export const AVATAR_BG_BY_INITIALS: Record<string, string> = {
  VP: '#051235',
  CB: '#3A4183',
  GP: '#6467C1',
  VN: '#1E3A5F',
  LA: '#4F549E',
  IP: '#2C3E7A',
  YR: '#585CAF',
  CL: '#475569',
};

export function getAvatarColor(initials: string): string {
  const key = (initials || '').toUpperCase().slice(0, 2);
  if (AVATAR_BG_BY_INITIALS[key]) return AVATAR_BG_BY_INITIALS[key];
  const corpTones = ['#051235', '#3A4183', '#6467C1', '#1E3A5F', '#4F549E', '#475569'];
  let hash = 0;
  for (let i = 0; i < key.length; i += 1) {
    hash = key.charCodeAt(i) + ((hash << 5) - hash);
  }
  return corpTones[Math.abs(hash) % corpTones.length];
}

export interface SemanticStatusTheme {
  category: 'backlog' | 'todo' | 'doing' | 'testing' | 'done' | 'blocked';
  bar: string;
  barText: string;
  barBorder?: string;
  bg: string;
  border: string;
  fg: string;
  dot: string;
}

const WHITE_THEME: SemanticStatusTheme = {
  category: 'backlog',
  bar: '#FFFFFF',
  barText: '#051235',
  barBorder: '#CBD5E1',
  bg: '#FFFFFF',
  border: '#CBD5E1',
  fg: '#475569',
  dot: '#94A3B8',
};

const BLUE_THEME: SemanticStatusTheme = {
  category: 'todo',
  bar: '#3B82F6',
  barText: '#FFFFFF',
  bg: '#EFF6FF',
  border: '#BFDBFE',
  fg: '#1D4ED8',
  dot: '#3B82F6',
};

const YELLOW_THEME: SemanticStatusTheme = {
  category: 'doing',
  bar: '#EAB308',
  barText: '#422006',
  bg: '#FEF9C3',
  border: '#FDE047',
  fg: '#854D0E',
  dot: '#EAB308',
};

const ORANGE_THEME: SemanticStatusTheme = {
  category: 'testing',
  bar: '#EA580C',
  barText: '#FFFFFF',
  bg: '#FFEDD5',
  border: '#FDBA74',
  fg: '#9A3412',
  dot: '#EA580C',
};

const GREEN_THEME: SemanticStatusTheme = {
  category: 'done',
  bar: '#22A06B',
  barText: '#FFFFFF',
  bg: '#DCFCE7',
  border: '#BBF7D0',
  fg: '#15803D',
  dot: '#22A06B',
};

const RED_THEME: SemanticStatusTheme = {
  category: 'blocked',
  bar: '#DC4C4C',
  barText: '#FFFFFF',
  bg: '#FEE2E2',
  border: '#FECACA',
  fg: '#B91C1C',
  dot: '#DC4C4C',
};

const INDIGO_THEME: SemanticStatusTheme = {
  category: 'todo',
  bar: '#6467C1',
  barText: '#FFFFFF',
  bg: '#EEF0FA',
  border: '#D8DCF2',
  fg: '#3A4183',
  dot: '#6467C1',
};

const SLATE_THEME: SemanticStatusTheme = {
  category: 'backlog',
  bar: '#475569',
  barText: '#FFFFFF',
  bg: '#F1F5F9',
  border: '#CBD5E1',
  fg: '#334155',
  dot: '#64748B',
};

/**
 * Contrato Estrito das 6 Cores/Estilos Semânticos dos 7 Status Padrão (Zero Neon):
 * 1. Branco / Transparente (BACKLOG | #FFFFFF / #F8FAFC)
 * 2. Azul (ANALISE | #3B82F6)
 * 3. Amarelo (DESENVOLVIMENTO | #EAB308 / #D99B26)
 * 4. Laranja (TESTE, HOMOLOGACAO | #EA580C / #F97316)
 * 5. Verde (DONE, CONCLUIDO | #22A06B / #16A34A)
 * 6. Vermelho (BLOCKED, STANDBY | #DC4C4C / #DC2626)
 */
export function getSemanticStatusTheme(
  statusKey: string,
  slaBehavior?: string,
  statusColor?: string
): SemanticStatusTheme {
  const hex = (statusColor || '').trim().toUpperCase();
  if (hex === '#FFFFFF' || hex === '#F8FAFC' || hex === 'TRANSPARENT') {
    return WHITE_THEME;
  }
  if (hex === '#DC4C4C' || hex === '#DC2626' || hex === '#EF4444') {
    return RED_THEME;
  }
  if (hex === '#22A06B' || hex === '#16A34A' || hex === '#15803D') {
    return GREEN_THEME;
  }
  if (hex === '#EA580C' || hex === '#F97316' || hex === '#D97706') {
    return ORANGE_THEME;
  }
  if (hex === '#EAB308' || hex === '#D99B26' || hex === '#CA8A04') {
    return YELLOW_THEME;
  }
  if (hex === '#3B82F6' || hex === '#2563EB' || hex === '#1D4ED8') {
    return BLUE_THEME;
  }
  if (hex === '#6467C1' || hex === '#3A4183' || hex === '#585CAF') {
    return INDIGO_THEME;
  }
  if (hex === '#475569' || hex === '#64748B') {
    return SLATE_THEME;
  }

  const k = (statusKey || '')
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  const beh = (slaBehavior || '').toLowerCase();

  if (
    k.includes('BLOCK') ||
    k.includes('STANDBY') ||
    k.includes('IMPED') ||
    beh === 'paused'
  ) {
    return RED_THEME;
  }

  if (
    k === 'DONE' ||
    k.includes('CONCLU') ||
    k.includes('FINALIZ') ||
    beh === 'completed'
  ) {
    return GREEN_THEME;
  }

  if (
    k.includes('TEST') ||
    k.includes('HOMOLOG') ||
    k.includes('QA') ||
    k.includes('VALID') ||
    beh === 'review'
  ) {
    return ORANGE_THEME;
  }

  if (
    k.includes('DESENVOLV') ||
    k.includes('PROGRESS') ||
    k.includes('ANDAMENTO') ||
    k.includes('DOING')
  ) {
    return YELLOW_THEME;
  }

  if (k === 'ANALISE' || k.includes('ANALIS')) {
    return BLUE_THEME;
  }

  if (k === 'BACKLOG') {
    return WHITE_THEME;
  }

  if (beh === 'active') {
    return YELLOW_THEME;
  }

  return BLUE_THEME;
}

export function getTypeBadge(itemType: ItemType | string): {
  icon: string;
  label: string;
  color: string;
} {
  switch (itemType) {
    case 'Epic':
      return { icon: '⚡', label: 'Épico', color: '#6467C1' };
    case 'Story':
      return { icon: '◈', label: 'Story', color: '#22A06B' };
    case 'Bug':
      return { icon: '●', label: 'Bug', color: '#DC4C4C' };
    case 'Sub-task':
      return { icon: '↳', label: 'Sub-task', color: '#64748B' };
    case 'Task':
    default:
      return { icon: '▪', label: 'Task', color: '#3B82F6' };
  }
}

function softBgFromHex(hex: string): { fg: string; bg: string; symbol: string } {
  const c = (hex || '').toUpperCase();
  if (c === '#DC4C4C' || c === '#DC2626') {
    return { fg: '#B91C1C', bg: '#FEE2E2', symbol: '●' };
  }
  if (c === '#EA580C' || c === '#F97316') {
    return { fg: '#9A3412', bg: '#FFEDD5', symbol: '▲' };
  }
  if (c === '#EAB308' || c === '#D99B26') {
    return { fg: '#854D0E', bg: '#FEF9C3', symbol: '▲' };
  }
  if (c === '#22A06B' || c === '#16A34A') {
    return { fg: '#15803D', bg: '#DCFCE7', symbol: '◆' };
  }
  if (c === '#3B82F6' || c === '#2563EB') {
    return { fg: '#1D4ED8', bg: '#EFF6FF', symbol: '◆' };
  }
  if (c === '#64748B' || c === '#475569') {
    return { fg: '#475569', bg: '#F1F5F9', symbol: '▽' };
  }
  return { fg: '#3A4183', bg: '#EEF0FA', symbol: '◆' };
}

export function getPriorityMeta(
  priorityKey: Priority | string,
  spacePriorities?: PriorityDef[]
): {
  label: string;
  symbol: string;
  color: string;
  bg: string;
} {
  if (spacePriorities && spacePriorities.length > 0) {
    const found = spacePriorities.find(
      (p) => p.key.toLowerCase() === String(priorityKey || '').toLowerCase()
    );
    if (found) {
      const style = softBgFromHex(found.color);
      const symbolByKey =
        found.key === 'high'
          ? '▲'
          : found.key === 'low'
            ? '▽'
            : found.key === 'critical'
              ? '●'
              : style.symbol;
      return {
        label: found.label,
        symbol: symbolByKey,
        color: style.fg,
        bg: style.bg,
      };
    }
  }

  switch (String(priorityKey || '').toLowerCase()) {
    case 'critical':
      return { label: 'Crítica', symbol: '●', color: '#B91C1C', bg: '#FEE2E2' };
    case 'high':
      return { label: 'Alta', symbol: '▲', color: '#9A3412', bg: '#FFEDD5' };
    case 'low':
      return { label: 'Baixa', symbol: '▽', color: '#475569', bg: '#F1F5F9' };
    case 'medium':
      return { label: 'Média', symbol: '◆', color: '#1D4ED8', bg: '#EFF6FF' };
    default:
      return {
        label: priorityKey ? String(priorityKey) : 'Média',
        symbol: '◆',
        color: '#3A4183',
        bg: '#EEF0FA',
      };
  }
}

export function resolveEffectiveSpaceRole(
  currentUser: User | null | undefined,
  schema?: SpaceSchema,
  spaces?: Space[],
  activeSpaceKey?: string
): SpaceRole {
  const emailLower = (currentUser?.email || '').toLowerCase();
  if (
    currentUser?.is_main_admin ||
    emailLower === 'vinicius.pinheiro@grupopermaneo.com.br' ||
    emailLower === 'guilherme.pandur@grupopermaneo.com.br'
  ) {
    return 'main_admin';
  }
  if (schema?.my_role) return schema.my_role;
  const sp = spaces?.find((s) => s.key === activeSpaceKey);
  if (sp?.my_role) return sp.my_role;
  if (currentUser?.role === 'admin') return 'main_admin';
  if (currentUser?.role === 'manager') return 'space_admin';
  if (currentUser?.role === 'edit') return 'editor';
  return 'user';
}

export function canCustomizeSpaceRole(role: SpaceRole): boolean {
  return role === 'main_admin' || role === 'space_admin' || role === 'editor';
}

export function canManageMembersRole(role: SpaceRole): boolean {
  return role === 'main_admin' || role === 'space_admin';
}

export function getSpaceRoleBadge(role?: SpaceRole): {
  label: string;
  shortLabel: string;
  bg: string;
  fg: string;
  border: string;
} {
  switch (role) {
    case 'main_admin':
      return {
        label: 'Main Admin',
        shortLabel: 'Main Admin',
        bg: '#051235',
        fg: '#FFFFFF',
        border: '#051235',
      };
    case 'space_admin':
      return {
        label: 'Admin do Espaço (Co-Owner)',
        shortLabel: 'Co-Owner',
        bg: '#EEF0FA',
        fg: '#3A4183',
        border: '#D8DCF2',
      };
    case 'editor':
      return {
        label: 'Editor',
        shortLabel: 'Editor',
        bg: '#EFF6FF',
        fg: '#1D4ED8',
        border: '#BFDBFE',
      };
    case 'user':
    default:
      return {
        label: 'User',
        shortLabel: 'User',
        bg: '#F1F5F9',
        fg: '#475569',
        border: '#CBD5E1',
      };
  }
}

export function getTodayBrtYmd(): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Sao_Paulo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

export function getSlaBadge(slaStatus: string): {
  label: string;
  color: string;
  bg: string;
} {
  switch (slaStatus) {
    case 'breached':
      return { label: 'SLA Estourado', color: '#B91C1C', bg: '#FEE2E2' };
    case 'at_risk':
      return { label: 'SLA em Risco', color: '#854D0E', bg: '#FEF9C3' };
    case 'paused':
      return { label: 'SLA Pausado', color: '#B91C1C', bg: '#FEE2E2' };
    case 'completed':
      return { label: 'SLA Cumprido', color: '#15803D', bg: '#DCFCE7' };
    case 'on_track':
    default:
      return { label: 'SLA no Prazo', color: '#15803D', bg: '#DCFCE7' };
  }
}

export function formatShortDate(isoOrYmd?: string): string {
  if (!isoOrYmd) return '—';
  const d = new Date(isoOrYmd.length === 10 ? `${isoOrYmd}T12:00:00` : isoOrYmd);
  if (Number.isNaN(d.getTime())) return isoOrYmd;
  return d.toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' });
}

export function formatDateTime(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatHours(h?: number): string {
  const val = Number(h || 0);
  return `${val.toFixed(1)}h`;
}

export function addDaysYmd(ymd: string, deltaDays: number): string {
  const base = ymd && ymd.length >= 10 ? ymd.slice(0, 10) : getTodayBrtYmd();
  const [y, m, d] = base.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + deltaDays));
  return dt.toISOString().slice(0, 10);
}

export function diffDaysYmd(startYmd: string, endYmd: string): number {
  const [y1, m1, d1] = startYmd.slice(0, 10).split('-').map(Number);
  const [y2, m2, d2] = endYmd.slice(0, 10).split('-').map(Number);
  const t1 = Date.UTC(y1, (m1 || 1) - 1, d1 || 1);
  const t2 = Date.UTC(y2, (m2 || 1) - 1, d2 || 1);
  return Math.round((t2 - t1) / 86400000);
}

export interface PredictiveSlaRisk {
  level: 'breach' | 'at_risk';
  label: 'Breach' | 'At Risk';
  bg: string;
  fg: string;
  border: string;
  reason: string;
}

/**
 * Calcula risco preditivo de SLA / prazo para cards ativos com base em:
 * - sla_status explícito ('breached' | 'at_risk')
 * - data de entrega vencida ou <= 2 dias com progresso < 80%
 * - consumo >= 75% do sla_target_hours com progresso < 80%
 */
export function getPredictiveSlaRisk(
  item: WorkItem,
  statuses?: StatusDef[]
): PredictiveSlaRisk | null {
  const st = statuses?.find((s) => s.key === item.status);
  if (
    item.status === 'DONE' ||
    st?.sla_behavior === 'completed' ||
    item.sla_status === 'completed' ||
    (item.progress_breakdown?.children_count > 0 &&
      item.progress_breakdown.done_pct >= 100)
  ) {
    return null;
  }

  const todayYmd = getTodayBrtYmd();
  const dueYmd = item.due_date ? item.due_date.slice(0, 10) : '';
  const donePct = item.progress_breakdown?.done_pct ?? 0;

  if (item.sla_status === 'breached' || (dueYmd && dueYmd < todayYmd)) {
    return {
      level: 'breach',
      label: 'Breach',
      bg: '#FEE2E2',
      fg: '#B91C1C',
      border: '#FECACA',
      reason:
        dueYmd && dueYmd < todayYmd
          ? `Prazo vencido (${formatShortDate(dueYmd)})`
          : 'SLA estourado',
    };
  }

  if (item.sla_target_hours > 0) {
    const slaUsedPct =
      (item.active_business_mins / (item.sla_target_hours * 60)) * 100;
    if (slaUsedPct >= 100) {
      return {
        level: 'breach',
        label: 'Breach',
        bg: '#FEE2E2',
        fg: '#B91C1C',
        border: '#FECACA',
        reason: `SLA de ${item.sla_target_hours}h atingido`,
      };
    }
    if (slaUsedPct >= 75 && donePct < 80) {
      return {
        level: 'at_risk',
        label: 'At Risk',
        bg: '#FEF9C3',
        fg: '#854D0E',
        border: '#FDE047',
        reason: `${Math.round(slaUsedPct)}% do SLA consumido com ${donePct}% concluído`,
      };
    }
  }

  if (item.sla_status === 'at_risk') {
    return {
      level: 'at_risk',
      label: 'At Risk',
      bg: '#FEF9C3',
      fg: '#854D0E',
      border: '#FDE047',
      reason: 'SLA em risco',
    };
  }

  if (dueYmd) {
    const daysLeft = diffDaysYmd(todayYmd, dueYmd);
    if (daysLeft >= 0 && daysLeft <= 2 && donePct < 80) {
      return {
        level: 'at_risk',
        label: 'At Risk',
        bg: '#FEF9C3',
        fg: '#854D0E',
        border: '#FDE047',
        reason:
          daysLeft === 0
            ? `Vence hoje com ${donePct}% concluído`
            : `Vence em ${daysLeft}d com ${donePct}% concluído`,
      };
    }
  }

  return null;
}
