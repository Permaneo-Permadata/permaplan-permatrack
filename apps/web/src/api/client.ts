import type {
  AgentRunPayload,
  AgentRunResponse,
  AiPlanEpicRequest,
  AiPlanEpicResponse,
  ApplyCopilotActionsResponse,
  ApplyWorkItemPlanRequest,
  ApplyWorkItemPlanResponse,
  AuditEntry,
  CardPlanResponse,
  CombinedItemsResponse,
  Comment,
  CopilotResponse,
  CustomFieldDef,
  FinOpsStatus,
  GanttCascadeRequest,
  GanttCascadeResponse,
  ItemDetailResponse,
  ItemsListResponse,
  LedgerEvent,
  OrgArea,
  OrgGroup,
  OverviewResponse,
  OverviewWidgetId,
  PermaTrackWorklog,
  PriorityDef,
  ProposedAction,
  Role,
  Space,
  SpaceMember,
  SpaceMemberInput,
  SpaceRole,
  SpaceSchema,
  SpaceWorkflowConfig,
  StatusDef,
  User,
  WorkItem,
  WorkItemAttachment,
  WorklogsResponse,
} from '../types/contract';
import { getTodayBrtYmd } from '../utils/format';
import { FALLBACK_PRIORITIES } from './fallbackData';

export function apiUrl(path: string): string {
  const base = (import.meta.env.BASE_URL || '/').replace(/\/+$/, '');
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  return `${base}${cleanPath}`;
}

export class ApiError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

export function formatUserError(
  err: unknown,
  fallback = 'Não foi possível concluir a solicitação.'
): string {
  const stripHttpPrefix = (raw: string) =>
    raw.replace(/^HTTP\s+\d{3}\s*(?:Forbidden|Unauthorized|Not Found|Conflict|Unprocessable Entity|Internal Server Error|Bad Request)?\s*[:\-–—]?\s*/i, '').trim();

  if (err instanceof ApiError) {
    const clean = stripHttpPrefix(err.message || '');
    const isGenericStatus =
      !clean ||
      /^\(?[A-Za-z\s]+\)?$/.test(clean) &&
        /^(forbidden|unauthorized|not found|conflict|bad request|internal server error|unprocessable entity)$/i.test(
          clean.replace(/[()]/g, '')
        );
    if (err.status === 401) {
      return 'Sua sessão expirou. Faça login novamente para continuar.';
    }
    if (err.status === 403) {
      return isGenericStatus
        ? 'Você não tem permissão para realizar esta ação.'
        : clean;
    }
    if (err.status >= 500) {
      return isGenericStatus
        ? 'Ocorreu um erro interno. Tente novamente em instantes.'
        : clean;
    }
    return isGenericStatus ? fallback : clean;
  }
  if (err instanceof Error && err.message.trim()) {
    const clean = stripHttpPrefix(err.message);
    return clean || fallback;
  }
  return fallback;
}

const initialLoggedOut = localStorage.getItem('permaplan_logged_out') === '1';
const isOfflineDemoEnv = import.meta.env.VITE_OFFLINE_DEMO === 'true';

let currentAuthMode = 'development';
let currentHeaderUserId =
  initialLoggedOut || !isOfflineDemoEnv
    ? ''
    : localStorage.getItem('permaplan_user_id') || 'usr_vp';
let authToken =
  initialLoggedOut || !isOfflineDemoEnv
    ? ''
    : localStorage.getItem('permaplan_token') || '';

export function setApiAuthMode(mode: string) {
  currentAuthMode = mode || 'development';
  if (currentAuthMode === 'production') {
    authToken = '';
    currentHeaderUserId = '';
    localStorage.removeItem('permaplan_token');
    localStorage.removeItem('permaplan_user_id');
  }
}

export function setApiUserId(userId: string) {
  if (currentAuthMode === 'production') {
    currentHeaderUserId = '';
    localStorage.removeItem('permaplan_user_id');
    if (userId) {
      localStorage.removeItem('permaplan_logged_out');
    }
    return;
  }
  currentHeaderUserId = userId;
  if (userId) {
    localStorage.setItem('permaplan_user_id', userId);
    localStorage.removeItem('permaplan_logged_out');
  } else {
    localStorage.removeItem('permaplan_user_id');
  }
}

export function getApiUserId(): string {
  return currentHeaderUserId;
}

export function setApiAuthToken(token: string) {
  if (currentAuthMode === 'production') {
    authToken = '';
    localStorage.removeItem('permaplan_token');
    if (token) {
      localStorage.removeItem('permaplan_logged_out');
    }
    return;
  }
  authToken = token;
  if (token) {
    localStorage.setItem('permaplan_token', token);
    localStorage.removeItem('permaplan_logged_out');
  } else {
    localStorage.removeItem('permaplan_token');
  }
}

export function clearApiSession() {
  authToken = '';
  currentHeaderUserId = '';
  localStorage.removeItem('permaplan_token');
  localStorage.removeItem('permaplan_user_id');
  if (import.meta.env.VITE_SSO_ONLY === 'true') {
    localStorage.removeItem('permaplan_logged_out');
  } else {
    localStorage.setItem('permaplan_logged_out', '1');
  }
}

export function normalizeWorkItem(raw: Partial<WorkItem>): WorkItem {
  const children = Array.isArray(raw.children)
    ? raw.children.map((c) => normalizeWorkItem(c))
    : [];
  const pb = raw.progress_breakdown || {
    done_pct: 0,
    active_pct: 0,
    todo_pct: 0,
    children_count: children.length,
  };
  const today = getTodayBrtYmd();
  return {
    id: raw.id || '',
    space_key: raw.space_key || 'PDTI',
    space_name: raw.space_name || undefined,
    code: raw.code || '',
    parent_id: raw.parent_id ?? null,
    parent_code: raw.parent_code || '',
    parent_title: raw.parent_title || '',
    level: Number(raw.level ?? 0),
    item_type: (raw.item_type as WorkItem['item_type']) || 'Task',
    title: raw.title || '',
    description: raw.description || '',
    area: raw.area || 'Dados & IA',
    assignee_id: raw.assignee_id || '',
    assignee_name: raw.assignee_name || 'Sem responsável',
    assignee_initials: raw.assignee_initials || '—',
    status: raw.status || 'BACKLOG',
    priority: (raw.priority as WorkItem['priority']) || 'medium',
    lexorank: Number(raw.lexorank ?? 1000),
    start_date: raw.start_date || today,
    due_date: raw.due_date || today,
    created_at: raw.created_at || new Date().toISOString(),
    updated_at: raw.updated_at || new Date().toISOString(),
    estimated_hours: Number(raw.estimated_hours ?? 0),
    direct_hours: Number(raw.direct_hours ?? 0),
    allocated_hours: Number(raw.allocated_hours ?? raw.direct_hours ?? 0),
    sla_target_hours: Number(raw.sla_target_hours ?? 24),
    active_business_mins: Number(raw.active_business_mins ?? 0),
    blocked_business_mins: Number(raw.blocked_business_mins ?? 0),
    sla_status: raw.sla_status || 'on_track',
    blocked_reason: raw.blocked_reason || '',
    custom_values:
      raw.custom_values && typeof raw.custom_values === 'object'
        ? raw.custom_values
        : {},
    dependencies: Array.isArray(raw.dependencies) ? raw.dependencies : [],
    touches: Array.isArray(raw.touches) ? raw.touches : undefined,
    conflicts: Array.isArray(raw.conflicts) ? raw.conflicts : undefined,
    progress_breakdown: {
      done_pct: Number(pb.done_pct ?? 0),
      active_pct: Number(pb.active_pct ?? 0),
      todo_pct: Number(pb.todo_pct ?? 0),
      children_count: Number(pb.children_count ?? children.length),
    },
    children,
  };
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  if (currentAuthMode !== 'production') {
    if (currentHeaderUserId) {
      headers['X-User-Id'] = currentHeaderUserId;
    }
    if (authToken) {
      headers.Authorization = `Bearer ${authToken}`;
    }
  }
  if (init?.body) {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(apiUrl(path), {
    ...init,
    cache: init?.cache ?? 'no-store',
    credentials: 'include',
    headers: {
      ...headers,
      ...(init?.headers as Record<string, string> | undefined),
    },
  });

  if (!res.ok) {
    let msg =
      res.status === 401
        ? 'Sua sessão expirou. Faça login novamente para continuar.'
        : res.status === 403
          ? 'Você não tem permissão para realizar esta ação.'
          : res.status >= 500
            ? 'Ocorreu um erro interno. Tente novamente em instantes.'
            : 'Não foi possível concluir a solicitação.';
    try {
      const errBody = await res.json();
      if (errBody && typeof errBody.error === 'string') {
        msg = errBody.error;
      } else if (errBody && typeof errBody.message === 'string') {
        msg = errBody.message;
      } else if (errBody && typeof errBody.detail === 'string') {
        msg = errBody.detail;
      }
    } catch {
      // keep default friendly message
    }
    throw new ApiError(res.status, msg);
  }

  if (res.status === 204) {
    return {} as T;
  }
  return (await res.json()) as T;
}

export const api = {
  getMe: () =>
    requestJson<{
      user: User;
      users_directory: User[];
      google_client_id?: string;
      auth_mode?: string;
    }>('/api/me'),

  login: async (email: string, password: string) => {
    const res = await requestJson<{
      ok: boolean;
      token?: string;
      auth_mode?: string;
      user: User;
    }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
    if (res.auth_mode) {
      setApiAuthMode(res.auth_mode);
    }
    if (currentAuthMode !== 'production') {
      setApiAuthToken(res.token || '');
      if (res.user?.id) {
        setApiUserId(res.user.id);
      }
    } else {
      localStorage.removeItem('permaplan_logged_out');
    }
    return res;
  },

  getAuthConfig: async (): Promise<{
    ok?: boolean;
    auth_mode?: string;
    google_client_id?: string;
  }> => {
    return requestJson('/api/auth/config');
  },

  loginWithGoogle: async (payload: {
    credential?: string;
    email?: string;
    name?: string;
  }) => {
    const res = await requestJson<{
      ok: boolean;
      token?: string;
      auth_mode?: string;
      user: User;
    }>('/api/auth/google', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (res.auth_mode) {
      setApiAuthMode(res.auth_mode);
    }
    if (currentAuthMode !== 'production') {
      setApiAuthToken(res.token || '');
      if (res.user?.id) {
        setApiUserId(res.user.id);
      }
    } else {
      localStorage.removeItem('permaplan_logged_out');
    }
    return res;
  },

  logout: async (): Promise<void> => {
    try {
      await fetch(apiUrl('/api/auth/logout'), {
        method: 'POST',
        credentials: 'include',
        headers: authToken ? { Authorization: `Bearer ${authToken}` } : {},
      });
    } catch {
      // ignore offline or missing logout endpoint
    }
    clearApiSession();
  },

  getSpaces: async (): Promise<Space[]> => {
    const res = await requestJson<{ spaces: Space[] }>('/api/spaces');
    return Array.isArray(res.spaces) ? res.spaces : [];
  },

  createSpace: async (payload: {
    key: string;
    name: string;
    description?: string;
    owner_email?: string;
    owner_name?: string;
    extra_members?: SpaceMemberInput[];
  }): Promise<Space> => {
    const res = await requestJson<{ space?: Space } & Partial<Space>>(
      '/api/spaces',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
    return (res.space || res) as Space;
  },

  deleteSpace: (spaceKey: string) =>
    requestJson<{ ok: boolean }>(
      `/api/spaces/${encodeURIComponent(spaceKey)}`,
      {
        method: 'DELETE',
      }
    ),

  getSpaceMembers: async (
    spaceKey: string
  ): Promise<{
    space_key: string;
    my_role: SpaceRole;
    main_admins: User[];
    members: SpaceMember[];
  }> => {
    const res = await requestJson<{
      space_key?: string;
      my_role?: SpaceRole;
      main_admins?: User[];
      members?: SpaceMember[];
    }>(`/api/spaces/${encodeURIComponent(spaceKey)}/members`);
    return {
      space_key: res.space_key || spaceKey,
      my_role: res.my_role || 'user',
      main_admins: Array.isArray(res.main_admins) ? res.main_admins : [],
      members: Array.isArray(res.members) ? res.members : [],
    };
  },

  addSpaceMember: (
    spaceKey: string,
    payload: {
      email: string;
      name?: string;
      area?: string;
      space_role: 'space_admin' | 'editor' | 'user';
    }
  ) =>
    requestJson<{ member?: SpaceMember } & Partial<SpaceMember>>(
      `/api/spaces/${encodeURIComponent(spaceKey)}/members`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  updateSpaceMember: (
    spaceKey: string,
    memberId: string,
    spaceRole: 'space_admin' | 'editor' | 'user'
  ) =>
    requestJson<{ member?: SpaceMember } & Partial<SpaceMember>>(
      `/api/spaces/${encodeURIComponent(spaceKey)}/members/${encodeURIComponent(memberId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ space_role: spaceRole }),
      }
    ),

  removeSpaceMember: (spaceKey: string, memberId: string) =>
    requestJson<{ ok: boolean }>(
      `/api/spaces/${encodeURIComponent(spaceKey)}/members/${encodeURIComponent(memberId)}`,
      {
        method: 'DELETE',
      }
    ),

  getSpaceSchema: async (spaceKey: string): Promise<SpaceSchema> => {
    const res = await requestJson<SpaceSchema>(
      `/api/spaces/${encodeURIComponent(spaceKey)}/schema`
    );
    const prioritiesRaw = Array.isArray(res.priorities)
      ? res.priorities
      : FALLBACK_PRIORITIES;
    return {
      space: res.space,
      my_role: res.my_role || res.space?.my_role,
      statuses: (res.statuses || [])
        .map((s) => ({
          ...s,
          wip_limit: Number(s.wip_limit ?? 0),
          requires_note: Boolean(s.requires_note),
        }))
        .sort((a, b) => a.position - b.position),
      priorities: prioritiesRaw
        .map((p, idx) => ({
          ...p,
          position: Number(p.position ?? (idx + 1) * 100),
        }))
        .sort((a, b) => a.position - b.position),
      custom_fields: (res.custom_fields || [])
        .map((cf) => ({
          ...cf,
          options: Array.isArray(cf.options) ? cf.options : [],
          show_in_grid: cf.show_in_grid !== false,
          show_in_ticket: cf.show_in_ticket !== false,
        }))
        .sort((a, b) => a.position - b.position),
    };
  },

  createStatus: (
    spaceKey: string,
    payload: Omit<StatusDef, 'id' | 'position'> & { position?: number }
  ) =>
    requestJson<StatusDef>(
      `/api/spaces/${encodeURIComponent(spaceKey)}/statuses`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  reorderStatuses: (spaceKey: string, orderedIds: string[]) =>
    requestJson<{ ok: boolean }>(
      `/api/spaces/${encodeURIComponent(spaceKey)}/statuses/reorder`,
      {
        method: 'PATCH',
        body: JSON.stringify({ ordered_ids: orderedIds }),
      }
    ),

  updateStatus: (
    spaceKey: string,
    statusId: string,
    patch: Partial<StatusDef>
  ) =>
    requestJson<StatusDef>(
      `/api/spaces/${encodeURIComponent(spaceKey)}/statuses/${encodeURIComponent(statusId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      }
    ),

  deleteStatus: (spaceKey: string, statusId: string) =>
    requestJson<{ ok: boolean }>(
      `/api/spaces/${encodeURIComponent(spaceKey)}/statuses/${encodeURIComponent(statusId)}`,
      {
        method: 'DELETE',
      }
    ),

  updateSpaceWorkflow: (
    spaceKey: string,
    payload: {
      require_assignee_on_active: boolean;
      require_note_on_blocked: boolean;
      enforce_wip_limit: boolean;
    }
  ) =>
    requestJson<{ ok: boolean; workflow: SpaceWorkflowConfig }>(
      `/api/spaces/${encodeURIComponent(spaceKey)}/workflow`,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      }
    ),

  listAttachments: async (itemId: string): Promise<WorkItemAttachment[]> => {
    const res = await requestJson<{ attachments: WorkItemAttachment[] }>(
      `/api/items/${encodeURIComponent(itemId)}/attachments`
    );
    return Array.isArray(res.attachments) ? res.attachments : [];
  },

  uploadAttachment: async (
    itemId: string,
    file: File
  ): Promise<WorkItemAttachment> => {
    const fd = new FormData();
    fd.append('file', file);
    const headers: Record<string, string> = {};
    if (currentHeaderUserId) headers['X-User-Id'] = currentHeaderUserId;
    if (authToken) headers['Authorization'] = `Bearer ${authToken}`;
    const res = await fetch(
      apiUrl(`/api/items/${encodeURIComponent(itemId)}/attachments`),
      {
        method: 'POST',
        credentials: 'include',
        headers,
        body: fd,
      }
    );
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      error?: string;
      attachment?: WorkItemAttachment;
    };
    if (!res.ok || !data.attachment) {
      throw new ApiError(
        res.status,
        data.error || 'Não foi possível anexar o arquivo. Tente novamente.'
      );
    }
    return data.attachment;
  },

  deleteAttachment: (attachmentId: string) =>
    requestJson<{ ok: boolean }>(
      `/api/attachments/${encodeURIComponent(attachmentId)}`,
      { method: 'DELETE' }
    ),

  getAttachmentDownloadUrl: (attachmentId: string) =>
    apiUrl(`/api/attachments/${encodeURIComponent(attachmentId)}`),

  createPriority: (
    spaceKey: string,
    payload: { key?: string; label: string; color: string; position?: number }
  ) =>
    requestJson<PriorityDef>(
      `/api/spaces/${encodeURIComponent(spaceKey)}/priorities`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  updatePriority: (
    spaceKey: string,
    priorityId: string,
    patch: Partial<PriorityDef>
  ) =>
    requestJson<PriorityDef>(
      `/api/spaces/${encodeURIComponent(spaceKey)}/priorities/${encodeURIComponent(priorityId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      }
    ),

  reorderPriorities: (spaceKey: string, orderedIds: string[]) =>
    requestJson<{ ok: boolean }>(
      `/api/spaces/${encodeURIComponent(spaceKey)}/priorities/reorder`,
      {
        method: 'PATCH',
        body: JSON.stringify({ ordered_ids: orderedIds }),
      }
    ),

  deletePriority: (spaceKey: string, priorityId: string) =>
    requestJson<{ ok: boolean }>(
      `/api/spaces/${encodeURIComponent(spaceKey)}/priorities/${encodeURIComponent(priorityId)}`,
      {
        method: 'DELETE',
      }
    ),

  createCustomField: (
    spaceKey: string,
    payload: Omit<CustomFieldDef, 'id' | 'position'> & { position?: number }
  ) =>
    requestJson<CustomFieldDef>(
      `/api/spaces/${encodeURIComponent(spaceKey)}/custom-fields`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  reorderCustomFields: (spaceKey: string, orderedIds: string[]) =>
    requestJson<{ ok: boolean }>(
      `/api/spaces/${encodeURIComponent(spaceKey)}/custom-fields/reorder`,
      {
        method: 'PATCH',
        body: JSON.stringify({ ordered_ids: orderedIds }),
      }
    ),

  deleteCustomField: (spaceKey: string, fieldId: string) =>
    requestJson<{ ok: boolean }>(
      `/api/spaces/${encodeURIComponent(spaceKey)}/custom-fields/${encodeURIComponent(fieldId)}`,
      {
        method: 'DELETE',
      }
    ),

  getItems: async (
    spaceKey: string,
    params?: { search?: string; assignee_id?: string; status?: string; area?: string }
  ): Promise<ItemsListResponse> => {
    const qs = new URLSearchParams();
    if (params?.search) qs.set('search', params.search);
    if (params?.assignee_id) qs.set('assignee_id', params.assignee_id);
    if (params?.status) qs.set('status', params.status);
    if (params?.area) qs.set('area', params.area);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    const res = await requestJson<ItemsListResponse>(
      `/api/spaces/${encodeURIComponent(spaceKey)}/items${suffix}`
    );
    return {
      flat_items: (res.flat_items || []).map(normalizeWorkItem),
      tree_items: (res.tree_items || []).map(normalizeWorkItem),
      total_count: Number(res.total_count ?? (res.flat_items || []).length),
      total_rollup_hours: Number(res.total_rollup_hours ?? 0),
    };
  },

  getItemDetail: async (itemId: string): Promise<ItemDetailResponse> => {
    const res = await requestJson<{
      item: WorkItem;
      comments?: Comment[];
      ledger?: LedgerEvent[];
      subtasks?: WorkItem[];
    }>(`/api/items/${encodeURIComponent(itemId)}`);
    return {
      item: normalizeWorkItem(res.item || {}),
      comments: Array.isArray(res.comments) ? res.comments : [],
      ledger: Array.isArray(res.ledger) ? res.ledger : [],
      subtasks: Array.isArray(res.subtasks)
        ? res.subtasks.map(normalizeWorkItem)
        : [],
    };
  },

  createItem: async (
    spaceKey: string,
    payload: Partial<WorkItem> & { title: string; item_type: WorkItem['item_type'] }
  ): Promise<WorkItem> => {
    const enriched = {
      ...payload,
      start_date: payload.start_date || getTodayBrtYmd(),
    };
    const res = await requestJson<{ item?: WorkItem } & Partial<WorkItem>>(
      `/api/spaces/${encodeURIComponent(spaceKey)}/items`,
      {
        method: 'POST',
        body: JSON.stringify(enriched),
      }
    );
    return normalizeWorkItem(res.item || res);
  },

  patchItem: async (
    itemId: string,
    patch: Record<string, unknown>
  ): Promise<WorkItem> => {
    const res = await requestJson<{ item?: WorkItem } & Partial<WorkItem>>(
      `/api/items/${encodeURIComponent(itemId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      }
    );
    return normalizeWorkItem(res.item || res);
  },

  deleteItem: (itemId: string) =>
    requestJson<{ ok: boolean }>(`/api/items/${encodeURIComponent(itemId)}`, {
      method: 'DELETE',
    }),

  deleteItemPermanently: (itemId: string) =>
    requestJson<{ ok: boolean; permanent?: boolean }>(
      `/api/items/${encodeURIComponent(itemId)}?permanent=true`,
      {
        method: 'DELETE',
      }
    ),

  addComment: (itemId: string, body: string) =>
    requestJson<{ comment?: Comment }>(
      `/api/items/${encodeURIComponent(itemId)}/comments`,
      {
        method: 'POST',
        body: JSON.stringify({ body }),
      }
    ),

  getOverview: async (spaceKey: string): Promise<OverviewResponse> => {
    const res = await requestJson<OverviewResponse>(
      `/api/spaces/${encodeURIComponent(spaceKey)}/overview`
    );
    const defaultOrder: OverviewWidgetId[] = [
      'kpis_7d',
      'donuts_row',
      'sla_health',
      'hours_allocation',
    ];
    const order =
      Array.isArray(res.widget_order) && res.widget_order.length > 0
        ? res.widget_order
        : defaultOrder;
    return {
      kpis_7d: {
        completed_7d: Number(res.kpis_7d?.completed_7d ?? 0),
        updated_7d: Number(res.kpis_7d?.updated_7d ?? 0),
        created_7d: Number(res.kpis_7d?.created_7d ?? 0),
        due_next_7d: Number(res.kpis_7d?.due_next_7d ?? 0),
      },
      total_items: Number(res.total_items ?? 0),
      by_status: Array.isArray(res.by_status) ? res.by_status : [],
      by_type: Array.isArray(res.by_type) ? res.by_type : [],
      by_assignee: Array.isArray(res.by_assignee) ? res.by_assignee : [],
      sla_summary: {
        on_track_count: Number(res.sla_summary?.on_track_count ?? 0),
        at_risk_count: Number(res.sla_summary?.at_risk_count ?? 0),
        breached_count: Number(res.sla_summary?.breached_count ?? 0),
        compliance_pct: Number(res.sla_summary?.compliance_pct ?? 100),
        avg_active_hours: Number(res.sla_summary?.avg_active_hours ?? 0),
        avg_blocked_hours: Number(res.sla_summary?.avg_blocked_hours ?? 0),
      },
      hours_by_area: Array.isArray(res.hours_by_area) ? res.hours_by_area : [],
      widget_order: order,
    };
  },

  saveOverviewLayout: (spaceKey: string, widgetOrder: OverviewWidgetId[]) =>
    requestJson<{ ok: boolean }>(
      `/api/spaces/${encodeURIComponent(spaceKey)}/overview-layout`,
      {
        method: 'PUT',
        body: JSON.stringify({ widget_order: widgetOrder }),
      }
    ),

  getWorklogs: async (
    spaceKey: string,
    assigneeId?: string
  ): Promise<WorklogsResponse> => {
    const qs = new URLSearchParams({ space_key: spaceKey });
    if (assigneeId) qs.set('assignee_id', assigneeId);
    const res = await requestJson<
      | WorklogsResponse
      | PermaTrackWorklog[]
      | { items?: PermaTrackWorklog[]; worklogs?: PermaTrackWorklog[]; total_allocated_hours?: number; daily_capacity_hours?: number }
    >(`/api/permatrack/worklogs?${qs.toString()}`);

    const list = Array.isArray(res)
      ? res
      : Array.isArray(res.worklogs)
        ? res.worklogs
        : Array.isArray((res as { items?: PermaTrackWorklog[] }).items)
          ? (res as { items: PermaTrackWorklog[] }).items
          : [];
    const normalized = list.map((w) => ({
      ...w,
      suggested_hours: Number(w.suggested_hours ?? w.allocated_hours ?? 0),
      allocated_hours: Number(w.allocated_hours ?? w.suggested_hours ?? 0),
      active_business_mins: Number(w.active_business_mins ?? 0),
      blocked_business_mins: Number(w.blocked_business_mins ?? 0),
      ai_justification: w.ai_justification || '',
      final_justification: w.final_justification || w.ai_justification || '',
      approval_status: w.approval_status || 'draft',
    }));
    const sum = normalized.reduce((acc, x) => acc + x.allocated_hours, 0);
    return {
      worklogs: normalized,
      total_allocated_hours:
        !Array.isArray(res) && typeof res.total_allocated_hours === 'number'
          ? res.total_allocated_hours
          : Number(sum.toFixed(2)),
      daily_capacity_hours:
        !Array.isArray(res) && typeof res.daily_capacity_hours === 'number'
          ? res.daily_capacity_hours
          : 8.0,
    };
  },

  generateWorklogDrafts: (
    spaceKey: string,
    assigneeId: string,
    targetDate: string
  ) =>
    requestJson<{ worklogs?: PermaTrackWorklog[]; generated_count?: number }>(
      '/api/permatrack/generate-drafts',
      {
        method: 'POST',
        body: JSON.stringify({
          space_key: spaceKey,
          assignee_id: assigneeId,
          target_date: targetDate,
        }),
      }
    ),

  patchWorklog: (
    worklogId: string,
    payload: {
      allocated_hours: number;
      final_justification: string;
      approval_status: PermaTrackWorklog['approval_status'];
    }
  ) =>
    requestJson<{ worklog?: PermaTrackWorklog }>(
      `/api/permatrack/worklogs/${encodeURIComponent(worklogId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }
    ),

  askCopilot: (spaceKey: string, question: string) =>
    requestJson<CopilotResponse>('/api/copilot/ask', {
      method: 'POST',
      body: JSON.stringify({ space_key: spaceKey, question }),
    }),

  getAdminUsers: async (): Promise<{
    users: User[];
    memberships: SpaceMember[];
    areas: OrgArea[];
    groups: OrgGroup[];
    audit_log: AuditEntry[];
  }> => {
    const res = await requestJson<{
      users: User[];
      memberships?: SpaceMember[];
      areas?: OrgArea[];
      groups?: OrgGroup[];
      audit_log?: AuditEntry[];
    }>('/api/admin/users');
    return {
      users: Array.isArray(res.users) ? res.users : [],
      memberships: Array.isArray(res.memberships) ? res.memberships : [],
      areas: Array.isArray(res.areas) ? res.areas : [],
      groups: Array.isArray(res.groups) ? res.groups : [],
      audit_log: Array.isArray(res.audit_log) ? res.audit_log : [],
    };
  },

  createAdminUser: (payload: {
    name: string;
    email: string;
    area: string;
    role: Role;
    password?: string;
  }) =>
    requestJson<{ user?: User }>('/api/admin/users', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  patchAdminUser: (
    userId: string,
    patch: { role?: Role; active?: boolean; area?: string; name?: string }
  ) =>
    requestJson<{ user?: User }>(
      `/api/admin/users/${encodeURIComponent(userId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      }
    ),

  deleteAdminUser: (userId: string) =>
    requestJson<{ ok: boolean }>(
      `/api/admin/users/${encodeURIComponent(userId)}`,
      {
        method: 'DELETE',
      }
    ),

  syncWorkspaceUsers: () =>
    requestJson<{
      ok: boolean;
      source: string;
      bytes_processed: number;
      total_fetched: number;
      created: number;
      updated: number;
    }>('/api/admin/users/sync-workspace', {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  getOrgAreas: async (): Promise<OrgArea[]> => {
    const res = await requestJson<{ areas?: OrgArea[] }>('/api/admin/areas');
    return Array.isArray(res.areas) ? res.areas : [];
  },

  createOrgArea: (payload: {
    name: string;
    description?: string;
    color?: string;
  }) =>
    requestJson<{ area?: OrgArea }>('/api/admin/areas', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateOrgArea: (
    areaId: string,
    patch: { name?: string; description?: string; color?: string }
  ) =>
    requestJson<{ area?: OrgArea }>(
      `/api/admin/areas/${encodeURIComponent(areaId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      }
    ),

  deleteOrgArea: (areaId: string) =>
    requestJson<{ ok: boolean; migrated_users?: number }>(
      `/api/admin/areas/${encodeURIComponent(areaId)}`,
      {
        method: 'DELETE',
      }
    ),

  assignUsersToArea: (areaId: string, userIds: string[]) =>
    requestJson<{ ok: boolean; updated_users: number }>(
      `/api/admin/areas/${encodeURIComponent(areaId)}/assign`,
      {
        method: 'POST',
        body: JSON.stringify({ user_ids: userIds }),
      }
    ),

  getOrgGroups: async (): Promise<OrgGroup[]> => {
    const res = await requestJson<{ groups?: OrgGroup[] }>('/api/admin/groups');
    return Array.isArray(res.groups) ? res.groups : [];
  },

  createOrgGroup: (payload: {
    name: string;
    description?: string;
    color?: string;
    user_ids?: string[];
  }) =>
    requestJson<{ group?: OrgGroup }>('/api/admin/groups', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateOrgGroup: (
    groupId: string,
    patch: { name?: string; description?: string; color?: string }
  ) =>
    requestJson<{ group?: OrgGroup }>(
      `/api/admin/groups/${encodeURIComponent(groupId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      }
    ),

  deleteOrgGroup: (groupId: string) =>
    requestJson<{ ok: boolean }>(
      `/api/admin/groups/${encodeURIComponent(groupId)}`,
      {
        method: 'DELETE',
      }
    ),

  setOrgGroupMembers: (groupId: string, userIds: string[]) =>
    requestJson<{ group?: OrgGroup }>(
      `/api/admin/groups/${encodeURIComponent(groupId)}/members`,
      {
        method: 'PUT',
        body: JSON.stringify({ user_ids: userIds }),
      }
    ),

  grantOrgGroupToSpace: (
    groupId: string,
    spaceKey: string,
    spaceRole: 'space_admin' | 'editor' | 'user'
  ) =>
    requestJson<{ ok: boolean; granted_count: number }>(
      `/api/admin/groups/${encodeURIComponent(groupId)}/grant-space`,
      {
        method: 'POST',
        body: JSON.stringify({ space_key: spaceKey, space_role: spaceRole }),
      }
    ),

  planEpicWithAi: (spaceKey: string, payload: AiPlanEpicRequest) =>
    requestJson<AiPlanEpicResponse>(
      `/api/spaces/${encodeURIComponent(spaceKey)}/ai-plan-epic`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  cascadeGantt: (spaceKey: string, payload: GanttCascadeRequest) =>
    requestJson<GanttCascadeResponse>(
      `/api/spaces/${encodeURIComponent(spaceKey)}/gantt/cascade`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  // ==================== HARN SANDBOX (F1 - F6) ====================

  applyCopilotActions: async (
    spaceKey: string,
    actions: ProposedAction[]
  ): Promise<ApplyCopilotActionsResponse> => {
    const res = await requestJson<ApplyCopilotActionsResponse>(
      '/api/copilot/apply-actions',
      {
        method: 'POST',
        body: JSON.stringify({ space_key: spaceKey, actions }),
      }
    );
    return {
      ok: Boolean(res.ok),
      applied_count: Number(res.applied_count ?? 0),
      created_items: Array.isArray(res.created_items)
        ? res.created_items.map(normalizeWorkItem)
        : [],
      updated_items: Array.isArray(res.updated_items)
        ? res.updated_items.map(normalizeWorkItem)
        : [],
    };
  },

  planWorkItem: (itemId: string) =>
    requestJson<CardPlanResponse>(
      `/api/items/${encodeURIComponent(itemId)}/plan`,
      {
        method: 'POST',
        body: JSON.stringify({}),
      }
    ),

  applyWorkItemPlan: async (
    itemId: string,
    payload: ApplyWorkItemPlanRequest
  ): Promise<ApplyWorkItemPlanResponse> => {
    const res = await requestJson<ApplyWorkItemPlanResponse>(
      `/api/items/${encodeURIComponent(itemId)}/apply-plan`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
    return {
      ok: Boolean(res.ok),
      item: normalizeWorkItem(res.item || {}),
      created_subtasks: Array.isArray(res.created_subtasks)
        ? res.created_subtasks.map(normalizeWorkItem)
        : [],
    };
  },

  getCombinedItems: async (params?: {
    group_id?: string;
    space_keys?: string[];
  }): Promise<CombinedItemsResponse> => {
    const qs = new URLSearchParams();
    if (params?.group_id) qs.set('group_id', params.group_id);
    if (params?.space_keys && params.space_keys.length > 0) {
      qs.set('space_keys', params.space_keys.join(','));
    }
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    const res = await requestJson<
      Partial<CombinedItemsResponse> & {
        flat_items?: WorkItem[];
        tree_items?: WorkItem[];
      }
    >(`/api/spaces/combined/items${suffix}`);
    const rawFlat = Array.isArray(res.flat)
      ? res.flat
      : Array.isArray(res.flat_items)
        ? res.flat_items
        : Array.isArray(res.items)
          ? res.items
          : [];
    const rawTree = Array.isArray(res.items)
      ? res.items
      : Array.isArray(res.tree_items)
        ? res.tree_items
        : rawFlat;
    return {
      spaces_included: Array.isArray(res.spaces_included)
        ? res.spaces_included
        : [],
      group_applied: res.group_applied ?? null,
      items: rawTree.map(normalizeWorkItem),
      flat: rawFlat.map(normalizeWorkItem),
      conflicts_summary: res.conflicts_summary,
    };
  },

  triggerAgentRunWebhook: async (
    payload: AgentRunPayload
  ): Promise<AgentRunResponse> => {
    const res = await requestJson<AgentRunResponse>('/api/webhooks/agent-run', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return {
      ...res,
      item: res.item ? normalizeWorkItem(res.item) : undefined,
    };
  },

  getFinOpsStatus: () => requestJson<FinOpsStatus>('/api/finops/status'),

  updateFinOpsConfig: (maxCostUsd24h: number) =>
    requestJson<FinOpsStatus>('/api/finops/config', {
      method: 'PATCH',
      body: JSON.stringify({ max_cost_usd_24h: maxCostUsd24h }),
    }),
};
