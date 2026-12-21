import { create } from 'zustand';
import {
  api,
  ApiError,
  getApiUserId,
  setApiAuthMode,
  setApiAuthToken,
  setApiUserId,
} from '../api/client';
import {
  buildTreeFromFlat,
  FALLBACK_CUSTOM_FIELDS,
  FALLBACK_FLAT_ITEMS,
  FALLBACK_OVERVIEW,
  FALLBACK_PRIORITIES,
  FALLBACK_SPACE_MEMBERS,
  FALLBACK_SPACES,
  FALLBACK_STATUSES,
  FALLBACK_USERS,
  FALLBACK_WORKLOGS,
} from '../api/fallbackData';
import type {
  CombinedConflictsSummary,
  CustomFieldDef,
  FinOpsStatus,
  GanttZoom,
  ItemType,
  KanbanGroupBy,
  OrgGroup,
  OverviewResponse,
  OverviewWidgetId,
  PermaTrackWorklog,
  PriorityDef,
  Space,
  SpaceMember,
  SpaceRole,
  SpaceSchema,
  StatusDef,
  User,
  ViewMode,
  WorkItem,
} from '../types/contract';
import { getTodayBrtYmd } from '../utils/format';

export interface ToastItem {
  id: string;
  tone: 'success' | 'warning' | 'error' | 'info';
  message: string;
}

export interface CreateModalPrefill {
  parent_id?: string | null;
  parent_code?: string;
  status?: string;
  item_type?: ItemType;
}

export interface PendingBlockedTransition {
  itemId: string;
  itemCode: string;
  targetStatus: string;
  statusLabel: string;
  extraPatch?: Record<string, unknown>;
}

const EMPTY_OVERVIEW: OverviewResponse = {
  kpis_7d: { completed_7d: 0, updated_7d: 0, created_7d: 0, due_next_7d: 0 },
  total_items: 0,
  by_status: [],
  by_type: [],
  by_assignee: [],
  sla_summary: {
    on_track_count: 0,
    at_risk_count: 0,
    breached_count: 0,
    compliance_pct: 100,
    avg_active_hours: 0,
    avg_blocked_hours: 0,
  },
  hours_by_area: [],
  widget_order: ['kpis_7d', 'donuts_row', 'sla_health', 'hours_allocation'],
};

const EMPTY_USER: User = {
  id: '',
  name: 'Usuário',
  email: '',
  initials: '—',
  area: 'Geral',
  role: 'viewer',
  active: true,
  is_main_admin: false,
};

const isOfflineDemoEnv = import.meta.env.VITE_OFFLINE_DEMO === 'true';

interface AppState {
  theme: 'dark' | 'light';
  isOfflineFallback: boolean;
  bootstrapError: string | null;
  sseConnected: boolean;
  lastSsePulse: number;
  loadingInitial: boolean;

  isAuthenticated: boolean;
  googleClientId: string;
  authMode: string;

  currentUserId: string;
  currentUser: User;
  usersDirectory: User[];

  spaces: Space[];
  activeSpaceKey: string;
  schema: SpaceSchema;

  combinedMode: boolean;
  combinedGroupId: string;
  combinedSpacesIncluded: Space[];
  combinedConflictsSummary: CombinedConflictsSummary | null;
  finopsStatus: FinOpsStatus | null;
  orgGroups: OrgGroup[];

  flatItems: WorkItem[];
  treeItems: WorkItem[];
  totalCount: number;
  totalRollupHours: number;

  overview: OverviewResponse;
  worklogs: PermaTrackWorklog[];

  activeView: ViewMode;
  globalSearch: string;
  kanbanAssigneeFilter: string | null;
  kanbanGroupBy: KanbanGroupBy;
  ganttZoom: GanttZoom;

  activeTicketId: string | null;
  drawerRefreshTick: number;
  createModalPrefill: CreateModalPrefill | null;
  pendingBlocked: PendingBlockedTransition | null;
  isCopilotOpen: boolean;
  isAiEpicModalOpen: boolean;
  isAdminModalOpen: boolean;
  isSpacePermissionsModalOpen: boolean;
  isCreateSpaceModalOpen: boolean;
  isPrioritiesModalOpen: boolean;
  isLoginModalOpen: boolean;
  isNewStatusModalOpen: boolean;
  editingStatus: StatusDef | null;
  isNewFieldModalOpen: boolean;
  isFinOpsModalOpen: boolean;

  toasts: ToastItem[];

  // Actions
  setTheme: (theme: 'dark' | 'light') => void;
  toggleTheme: () => void;
  pushToast: (message: string, tone?: ToastItem['tone']) => void;
  dismissToast: (id: string) => void;

  bootstrap: () => Promise<void>;
  loginWithGoogle: (payload: {
    credential?: string;
    email?: string;
    name?: string;
  }) => Promise<boolean>;
  logout: () => Promise<void>;
  switchUser: (userId: string) => Promise<void>;
  switchSpace: (spaceKey: string) => Promise<void>;
  openSpaceSettings: (spaceKey: string) => Promise<void>;
  loadSpaceData: () => Promise<void>;
  setCombinedMode: (enabled: boolean, groupId?: string) => Promise<void>;
  loadFinOpsStatus: () => Promise<void>;
  setFinOpsStatus: (status: FinOpsStatus) => void;
  updateFinOpsCap: (maxUsd: number) => Promise<boolean>;
  loadOrgGroups: () => Promise<void>;
  refreshWorkspaceSilently: () => Promise<void>;
  setSseStatus: (connected: boolean) => void;

  createSpace: (payload: {
    key: string;
    name: string;
    description?: string;
    owner_email?: string;
    owner_name?: string;
    extra_members?: {
      email: string;
      name?: string;
      space_role: 'space_admin' | 'editor' | 'user';
    }[];
  }) => Promise<Space | null>;
  updateSpaceWorkflow: (
    spaceKey: string,
    payload: {
      require_assignee_on_active: boolean;
      require_note_on_blocked: boolean;
      enforce_wip_limit: boolean;
    }
  ) => Promise<boolean>;
  deleteSpace: (spaceKey: string) => Promise<boolean>;

  getSpaceMembers: (spaceKey: string) => Promise<{
    space_key: string;
    my_role: SpaceRole;
    main_admins: User[];
    members: SpaceMember[];
  }>;
  addSpaceMember: (
    spaceKey: string,
    payload: {
      email: string;
      name?: string;
      area?: string;
      space_role: 'space_admin' | 'editor' | 'user';
    }
  ) => Promise<boolean>;
  updateSpaceMember: (
    spaceKey: string,
    memberId: string,
    spaceRole: 'space_admin' | 'editor' | 'user'
  ) => Promise<boolean>;
  removeSpaceMember: (spaceKey: string, memberId: string) => Promise<boolean>;

  setActiveView: (view: ViewMode) => void;
  setGlobalSearch: (q: string) => void;
  setKanbanAssigneeFilter: (userId: string | null) => void;
  setKanbanGroupBy: (groupBy: KanbanGroupBy) => void;
  setGanttZoom: (zoom: GanttZoom) => void;

  openTicketDrawer: (itemIdOrCode: string) => void;
  closeTicketDrawer: () => void;
  openCreateModal: (prefill?: CreateModalPrefill) => void;
  closeCreateModal: () => void;
  setCopilotOpen: (open: boolean) => void;
  setAiEpicModalOpen: (open: boolean) => void;
  setAdminModalOpen: (open: boolean) => void;
  setSpacePermissionsModalOpen: (open: boolean) => void;
  setCreateSpaceModalOpen: (open: boolean) => void;
  setPrioritiesModalOpen: (open: boolean) => void;
  setLoginModalOpen: (open: boolean) => void;
  setNewStatusModalOpen: (open: boolean, editing?: StatusDef | null) => void;
  setNewFieldModalOpen: (open: boolean) => void;
  setFinOpsModalOpen: (open: boolean) => void;
  cancelPendingBlocked: () => void;

  // Mutations
  createWorkItem: (
    payload: Partial<WorkItem> & { title: string; item_type: ItemType }
  ) => Promise<WorkItem | null>;
  updateWorkItem: (
    itemId: string,
    patch: Record<string, unknown>,
    silent?: boolean
  ) => Promise<boolean>;
  requestStatusTransition: (
    item: WorkItem,
    targetStatusKey: string,
    extraPatch?: Record<string, unknown>
  ) => Promise<void>;
  confirmBlockedTransition: (note: string) => Promise<void>;
  archiveWorkItem: (itemId: string) => Promise<boolean>;

  createNoCodeStatus: (
    payload: Omit<StatusDef, 'id' | 'position'>
  ) => Promise<boolean>;
  updateNoCodeStatus: (
    statusId: string,
    patch: Partial<StatusDef>
  ) => Promise<boolean>;
  reorderNoCodeStatuses: (orderedIds: string[]) => Promise<void>;
  deleteStatus: (spaceKey: string, statusId: string) => Promise<boolean>;

  createPriority: (
    spaceKey: string,
    payload: { key?: string; label: string; color: string; position?: number }
  ) => Promise<boolean>;
  updatePriority: (
    spaceKey: string,
    priorityId: string,
    patch: Partial<PriorityDef>
  ) => Promise<boolean>;
  reorderPriorities: (spaceKey: string, orderedIds: string[]) => Promise<void>;
  deletePriority: (spaceKey: string, priorityId: string) => Promise<boolean>;

  createNoCodeField: (
    payload: Omit<CustomFieldDef, 'id' | 'position'>
  ) => Promise<boolean>;
  reorderNoCodeFields: (orderedIds: string[]) => Promise<void>;
  deleteCustomField: (spaceKey: string, fieldId: string) => Promise<boolean>;

  saveOverviewOrder: (order: OverviewWidgetId[]) => Promise<void>;

  loadWorklogs: (assigneeId?: string) => Promise<void>;
  generateAiWorklogs: (assigneeId: string, targetDate: string) => Promise<void>;
  confirmOrApproveWorklog: (
    worklogId: string,
    allocatedHours: number,
    finalJustification: string,
    status: PermaTrackWorklog['approval_status']
  ) => Promise<void>;
}

const THEME_STORAGE_KEY = 'permaplan_theme_v2';

const initialTheme =
  (localStorage.getItem(THEME_STORAGE_KEY) as 'dark' | 'light' | null) || 'light';

function applyDomTheme(theme: 'dark' | 'light') {
  if (typeof document !== 'undefined') {
    document.documentElement.setAttribute('data-theme', theme);
    const meta = document.getElementById('meta-color-scheme');
    if (meta) meta.setAttribute('content', theme);
  }
}
applyDomTheme(initialTheme);

const envGoogleClientId =
  (import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined) || '';

export const useAppStore = create<AppState>((set, get) => ({
  theme: initialTheme,
  isOfflineFallback: false,
  bootstrapError: null,
  sseConnected: false,
  lastSsePulse: 0,
  loadingInitial: true,

  isAuthenticated:
    import.meta.env.VITE_SSO_ONLY === 'true' ||
    localStorage.getItem('permaplan_logged_out') !== '1',
  googleClientId: envGoogleClientId,
  authMode: 'development',

  currentUserId: getApiUserId(),
  currentUser: isOfflineDemoEnv ? FALLBACK_USERS[0] : EMPTY_USER,
  usersDirectory: isOfflineDemoEnv ? FALLBACK_USERS : [],

  spaces: isOfflineDemoEnv ? FALLBACK_SPACES : [],
  activeSpaceKey: localStorage.getItem('permaplan_space') || 'PDTI',
  schema: {
    space: isOfflineDemoEnv
      ? FALLBACK_SPACES[0]
      : { id: '', key: '', name: '' },
    my_role: isOfflineDemoEnv ? 'main_admin' : 'user',
    statuses: isOfflineDemoEnv ? FALLBACK_STATUSES : [],
    priorities: isOfflineDemoEnv ? FALLBACK_PRIORITIES : [],
    custom_fields: isOfflineDemoEnv ? FALLBACK_CUSTOM_FIELDS : [],
  },

  combinedMode: false,
  combinedGroupId: '',
  combinedSpacesIncluded: [],
  combinedConflictsSummary: null,
  finopsStatus: isOfflineDemoEnv
    ? {
        spend_24h_usd: 0.012,
        max_cost_usd_24h: 5.0,
        remaining_usd: 4.988,
        budget_exceeded: false,
        calls_24h: 4,
        oidc_jwks_enabled: true,
        origin_guard_enabled: true,
        sandbox_mode: false,
      }
    : null,
  orgGroups: [],

  flatItems: isOfflineDemoEnv ? FALLBACK_FLAT_ITEMS : [],
  treeItems: isOfflineDemoEnv ? buildTreeFromFlat(FALLBACK_FLAT_ITEMS) : [],
  totalCount: isOfflineDemoEnv ? FALLBACK_FLAT_ITEMS.length : 0,
  totalRollupHours: isOfflineDemoEnv ? 38.0 : 0,

  overview: isOfflineDemoEnv ? FALLBACK_OVERVIEW : EMPTY_OVERVIEW,
  worklogs: isOfflineDemoEnv ? FALLBACK_WORKLOGS : [],

  activeView: 'overview',
  globalSearch: '',
  kanbanAssigneeFilter: null,
  kanbanGroupBy: 'none',
  ganttZoom: 'weeks',

  activeTicketId: null,
  drawerRefreshTick: 0,
  createModalPrefill: null,
  pendingBlocked: null,
  isCopilotOpen: false,
  isAiEpicModalOpen: false,
  isAdminModalOpen: false,
  isSpacePermissionsModalOpen: false,
  isCreateSpaceModalOpen: false,
  isPrioritiesModalOpen: false,
  isLoginModalOpen: false,
  isNewStatusModalOpen: false,
  editingStatus: null,
  isNewFieldModalOpen: false,
  isFinOpsModalOpen: false,

  toasts: [],

  setTheme: (theme) => {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
    applyDomTheme(theme);
    set({ theme });
  },

  toggleTheme: () => {
    const next = get().theme === 'dark' ? 'light' : 'dark';
    get().setTheme(next);
  },

  pushToast: (message, tone = 'info') => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    set((s) => ({ toasts: [...s.toasts.slice(-4), { id, tone, message }] }));
    setTimeout(() => {
      get().dismissToast(id);
    }, 4400);
  },

  dismissToast: (id) => {
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
  },

  setSseStatus: (connected) => {
    set({ sseConnected: connected, lastSsePulse: Date.now() });
  },

  bootstrap: async () => {
    // Carrega auth_mode e google_client_id publicamente antes do login (evita form DEV em produção)
    let publicClientId = get().googleClientId || envGoogleClientId;
    let publicAuthMode = get().authMode || 'development';
    try {
      const cfg = await api.getAuthConfig();
      if (cfg?.google_client_id) {
        publicClientId = cfg.google_client_id;
      }
      if (cfg?.auth_mode) {
        publicAuthMode = cfg.auth_mode;
        setApiAuthMode(publicAuthMode);
      }
    } catch {
      // fallback silencioso se backend anterior não expuser /api/auth/config
    }

    if (import.meta.env.VITE_SSO_ONLY === 'true') {
      localStorage.removeItem('permaplan_logged_out');
    } else if (localStorage.getItem('permaplan_logged_out') === '1') {
      set({
        loadingInitial: false,
        isAuthenticated: false,
        googleClientId: publicClientId,
        authMode: publicAuthMode,
        spaces: [],
        flatItems: [],
        treeItems: [],
        totalCount: 0,
        totalRollupHours: 0,
      });
      return;
    }

    set({
      loadingInitial: true,
      bootstrapError: null,
      googleClientId: publicClientId,
      authMode: publicAuthMode,
    });
    try {
      const [meRes, spaces] = await Promise.all([api.getMe(), api.getSpaces()]);
      const resolvedClientId =
        meRes.google_client_id || publicClientId || envGoogleClientId;
      const resolvedAuthMode = meRes.auth_mode || publicAuthMode || 'development';
      setApiAuthMode(resolvedAuthMode);

      // Isolamento Multi-Espaço: se spaces === [], NÃO exibir fallback nem vazar dados!
      if (spaces.length === 0) {
        set({
          isOfflineFallback: false,
          loadingInitial: false,
          isAuthenticated: true,
          googleClientId: resolvedClientId,
          authMode: resolvedAuthMode,
          currentUser: meRes.user,
          currentUserId: meRes.user.id,
          usersDirectory:
            meRes.users_directory && meRes.users_directory.length > 0
              ? meRes.users_directory
              : [meRes.user],
          spaces: [],
          activeSpaceKey: '',
          schema: {
            space: { id: '', key: '', name: 'Sem Espaço' },
            my_role: meRes.user.is_main_admin ? 'main_admin' : 'user',
            statuses: [],
            priorities: FALLBACK_PRIORITIES,
            custom_fields: [],
          },
          flatItems: [],
          treeItems: [],
          totalCount: 0,
          totalRollupHours: 0,
          overview: EMPTY_OVERVIEW,
          worklogs: [],
          activeTicketId: null,
        });
        return;
      }

      const desiredKey = get().activeSpaceKey;
      const activeKey = spaces.some((s) => s.key === desiredKey)
        ? desiredKey
        : spaces[0].key;
      localStorage.setItem('permaplan_space', activeKey);

      const [schema, itemsRes, overview, wlRes] = await Promise.all([
        api.getSpaceSchema(activeKey),
        api.getItems(activeKey),
        api.getOverview(activeKey),
        api.getWorklogs(activeKey),
      ]);

      set({
        isOfflineFallback: false,
        loadingInitial: false,
        isAuthenticated: true,
        googleClientId: resolvedClientId,
        authMode: resolvedAuthMode,
        currentUser: meRes.user,
        currentUserId: meRes.user.id,
        usersDirectory:
          meRes.users_directory && meRes.users_directory.length > 0
            ? meRes.users_directory
            : [meRes.user],
        spaces,
        activeSpaceKey: activeKey,
        schema,
        flatItems: itemsRes.flat_items,
        treeItems:
          itemsRes.tree_items.length > 0
            ? itemsRes.tree_items
            : buildTreeFromFlat(itemsRes.flat_items),
        totalCount: itemsRes.total_count,
        totalRollupHours: itemsRes.total_rollup_hours,
        overview,
        worklogs: wlRes.worklogs,
      });

      // Carrega FinOps 24h e Grupos Multidisciplinares em paralelo (sem bloquear bootstrap)
      void get().loadFinOpsStatus();
      void get().loadOrgGroups();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        set({
          isOfflineFallback: false,
          bootstrapError: null,
          loadingInitial: false,
          isAuthenticated: false,
          spaces: [],
          flatItems: [],
          treeItems: [],
          totalCount: 0,
          totalRollupHours: 0,
          worklogs: [],
          overview: EMPTY_OVERVIEW,
        });
        return;
      }

      if (!(err instanceof ApiError) && isOfflineDemoEnv) {
        // Explicit offline demo mode only when VITE_OFFLINE_DEMO === 'true'
        set({
          isOfflineFallback: true,
          bootstrapError: null,
          loadingInitial: false,
          isAuthenticated: true,
          currentUser: FALLBACK_USERS[0],
          currentUserId: FALLBACK_USERS[0].id,
          usersDirectory: FALLBACK_USERS,
          spaces: FALLBACK_SPACES,
          schema: {
            space: FALLBACK_SPACES[0],
            my_role: 'main_admin',
            statuses: FALLBACK_STATUSES,
            priorities: FALLBACK_PRIORITIES,
            custom_fields: FALLBACK_CUSTOM_FIELDS,
          },
          flatItems: FALLBACK_FLAT_ITEMS,
          treeItems: buildTreeFromFlat(FALLBACK_FLAT_ITEMS),
          totalCount: FALLBACK_FLAT_ITEMS.length,
          totalRollupHours: 38.0,
          overview: FALLBACK_OVERVIEW,
          worklogs: FALLBACK_WORKLOGS,
        });
        return;
      }

      const errMsg =
        err instanceof Error
          ? err.message
          : 'Não foi possível conectar ao servidor PermaPlan.';
      set({
        isOfflineFallback: false,
        loadingInitial: false,
        bootstrapError: errMsg,
        spaces: [],
        flatItems: [],
        treeItems: [],
        totalCount: 0,
        totalRollupHours: 0,
        overview: EMPTY_OVERVIEW,
        worklogs: [],
      });
      get().pushToast(`Erro ao carregar workspace: ${errMsg}`, 'error');
    }
  },

  loginWithGoogle: async (payload) => {
    if (get().isOfflineFallback) {
      const emailLower = (payload.email || '').trim().toLowerCase();
      const existing = FALLBACK_USERS.find(
        (u) => u.email.toLowerCase() === emailLower
      );
      const user: User = existing || {
        id: `usr_${Date.now()}`,
        name:
          payload.name?.trim() ||
          emailLower.split('@')[0].replace(/[._-]+/g, ' '),
        email: emailLower || 'colaborador@grupopermaneo.com.br',
        initials: (payload.name || emailLower || 'GP')
          .slice(0, 2)
          .toUpperCase(),
        area: 'Geral',
        role: 'edit',
        active: true,
        is_main_admin:
          emailLower === 'vinicius.pinheiro@grupopermaneo.com.br' ||
          emailLower === 'guilherme.pandur@grupopermaneo.com.br',
      };
      setApiUserId(user.id);
      set({
        isAuthenticated: true,
        currentUser: user,
        currentUserId: user.id,
        isLoginModalOpen: false,
        spaces: user.is_main_admin || existing ? FALLBACK_SPACES : [],
      });
      get().pushToast(`Conta Google conectada: ${user.email}`, 'success');
      return true;
    }

    try {
      const res = await api.loginWithGoogle(payload);
      set({
        isAuthenticated: true,
        currentUser: res.user,
        currentUserId: res.user.id,
        isLoginModalOpen: false,
        activeTicketId: null,
      });
      await get().bootstrap();
      get().pushToast(
        `Conta Google conectada: ${res.user.name} (${res.user.email})`,
        'success'
      );
      return true;
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? `HTTP ${err.status}: ${err.message}`
          : 'Falha ao autenticar com Google Workspace';
      get().pushToast(msg, 'error');
      return false;
    }
  },

  logout: async () => {
    const portalUrl = (
      import.meta.env.VITE_PORTAL_URL || 'https://permahub.com.br'
    ).replace(/\/+$/, '');
    await api.logout();
    if (import.meta.env.VITE_SSO_ONLY === 'true') {
      window.location.replace(`${portalUrl}/login`);
      return;
    }
    set({
      isAuthenticated: false,
      activeTicketId: null,
      isCopilotOpen: false,
      isAdminModalOpen: false,
      isSpacePermissionsModalOpen: false,
      isCreateSpaceModalOpen: false,
      isPrioritiesModalOpen: false,
      isLoginModalOpen: false,
      isFinOpsModalOpen: false,
      combinedMode: false,
      combinedGroupId: '',
      combinedSpacesIncluded: [],
      combinedConflictsSummary: null,
      finopsStatus: null,
      orgGroups: [],
      spaces: [],
      flatItems: [],
      treeItems: [],
      totalCount: 0,
      totalRollupHours: 0,
      worklogs: [],
    });
    get().pushToast('Sessão encerrada com segurança.', 'info');
  },

  switchUser: async (userId) => {
    setApiAuthToken('');
    setApiUserId(userId);
    const localUser =
      get().usersDirectory.find((u) => u.id === userId) || get().currentUser;
    set({
      currentUserId: userId,
      currentUser: localUser,
      isAuthenticated: true,
      activeTicketId: null,
    });

    if (get().isOfflineFallback) {
      get().pushToast(`Perfil alternado para ${localUser.name}`, 'info');
      return;
    }

    await get().bootstrap();
    const updatedUser = get().currentUser;
    get().pushToast(`Conta ativa: ${updatedUser.name} (${updatedUser.email})`, 'success');
  },

  switchSpace: async (spaceKey) => {
    if (!spaceKey) return;
    localStorage.setItem('permaplan_space', spaceKey);
    set({
      activeSpaceKey: spaceKey,
      combinedMode: false,
      combinedGroupId: '',
      combinedConflictsSummary: null,
      activeTicketId: null,
    });
    await get().loadSpaceData();
  },

  loadSpaceData: async () => {
    const {
      isOfflineFallback,
      combinedMode,
      combinedGroupId,
      activeSpaceKey,
      spaces,
    } = get();

    const spaceKey =
      activeSpaceKey || (spaces.length > 0 ? spaces[0].key : '');

    if (isOfflineFallback) {
      if (combinedMode) {
        set({
          combinedSpacesIncluded: spaces,
          flatItems: FALLBACK_FLAT_ITEMS,
          treeItems: buildTreeFromFlat(FALLBACK_FLAT_ITEMS),
          totalCount: FALLBACK_FLAT_ITEMS.length,
        });
      } else {
        const sp =
          spaces.find((s) => s.key === spaceKey) || FALLBACK_SPACES[0];
        set((s) => ({
          schema: {
            ...s.schema,
            space: sp,
            my_role: sp.my_role || s.schema.my_role,
          },
        }));
      }
      return;
    }

    if (!spaceKey && !combinedMode) return;

    try {
      if (combinedMode) {
        const [combinedRes, schemaRes] = await Promise.all([
          api.getCombinedItems({
            group_id: combinedGroupId || undefined,
          }),
          spaceKey ? api.getSpaceSchema(spaceKey) : Promise.resolve(get().schema),
        ]);
        const flatList =
          combinedRes.flat && combinedRes.flat.length > 0
            ? combinedRes.flat
            : combinedRes.items || [];
        const hasNestedTree =
          combinedRes.items.length > 0 &&
          combinedRes.items.some((it) => it.children && it.children.length > 0);
        const treeList = hasNestedTree
          ? combinedRes.items
          : buildTreeFromFlat(flatList);
        const rollupSum = flatList.reduce(
          (acc, it) => acc + Number(it.direct_hours || 0),
          0
        );
        set({
          schema: schemaRes,
          combinedSpacesIncluded:
            combinedRes.spaces_included.length > 0
              ? combinedRes.spaces_included
              : spaces,
          combinedConflictsSummary: combinedRes.conflicts_summary ?? null,
          flatItems: flatList,
          treeItems: treeList,
          totalCount: flatList.length,
          totalRollupHours: Number(rollupSum.toFixed(2)),
        });
        return;
      }

      const [schema, itemsRes, overview, wlRes] = await Promise.all([
        api.getSpaceSchema(spaceKey),
        api.getItems(spaceKey),
        api.getOverview(spaceKey),
        api.getWorklogs(spaceKey),
      ]);
      set({
        schema,
        combinedConflictsSummary: null,
        flatItems: itemsRes.flat_items,
        treeItems:
          itemsRes.tree_items.length > 0
            ? itemsRes.tree_items
            : buildTreeFromFlat(itemsRes.flat_items),
        totalCount: itemsRes.total_count,
        totalRollupHours: itemsRes.total_rollup_hours,
        overview,
        worklogs: wlRes.worklogs,
      });
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Erro ao carregar dados do espaço';
      get().pushToast(msg, 'error');
    }
  },

  setCombinedMode: async (enabled, groupId) => {
    const nextGroupId =
      groupId !== undefined
        ? groupId
        : enabled
          ? get().combinedGroupId
          : '';
    const nextView =
      enabled && get().activeView === 'admin' ? 'kanban' : get().activeView;
    set({
      combinedMode: enabled,
      combinedGroupId: nextGroupId,
      activeView: nextView,
      activeTicketId: null,
    });
    if (enabled && get().orgGroups.length === 0) {
      void get().loadOrgGroups();
    }
    await get().loadSpaceData();
  },

  loadFinOpsStatus: async () => {
    if (get().isOfflineFallback || !get().isAuthenticated) return;
    try {
      const status = await api.getFinOpsStatus();
      set({ finopsStatus: status });
    } catch {
      // ignore if service unavailable
    }
  },

  setFinOpsStatus: (status) => {
    set((s) => ({
      finopsStatus: {
        ...(s.finopsStatus || {}),
        ...status,
      },
    }));
  },

  updateFinOpsCap: async (maxUsd) => {
    if (Number.isNaN(maxUsd) || maxUsd < 0) {
      get().pushToast('Informe um valor válido (>= 0) para o teto FinOps.', 'warning');
      return false;
    }
    if (get().isOfflineFallback) {
      set((s) => {
        const cur = s.finopsStatus || {
          spend_24h_usd: 0,
          max_cost_usd_24h: maxUsd,
          remaining_usd: maxUsd,
          budget_exceeded: false,
          calls_24h: 0,
          oidc_jwks_enabled: true,
          origin_guard_enabled: true,
          sandbox_mode: false,
        };
        const remaining = Math.max(0, maxUsd - cur.spend_24h_usd);
        return {
          finopsStatus: {
            ...cur,
            max_cost_usd_24h: maxUsd,
            remaining_usd: remaining,
            budget_exceeded: maxUsd > 0 && cur.spend_24h_usd >= maxUsd,
          },
        };
      });
      get().pushToast(`Teto FinOps 24h atualizado para US$ ${maxUsd.toFixed(2)}.`, 'success');
      return true;
    }
    try {
      const updated = await api.updateFinOpsConfig(maxUsd);
      set((s) => ({
        finopsStatus: {
          ...(s.finopsStatus || {}),
          ...updated,
        },
      }));
      get().pushToast(
        `Teto FinOps 24h atualizado para US$ ${Number(updated.max_cost_usd_24h ?? maxUsd).toFixed(2)}!`,
        'success'
      );
      return true;
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? `HTTP ${err.status}: ${err.message}`
          : 'Erro ao atualizar teto FinOps 24h';
      get().pushToast(msg, 'error');
      return false;
    }
  },

  loadOrgGroups: async () => {
    if (get().isOfflineFallback || !get().isAuthenticated) return;
    try {
      const groups = await api.getOrgGroups();
      set({ orgGroups: groups });
    } catch {
      // Usuários sem permissão de admin podem receber 403; degrada silenciosamente
    }
  },

  refreshWorkspaceSilently: async () => {
    if (get().isOfflineFallback || !get().isAuthenticated) return;
    try {
      const spaces = await api.getSpaces();
      if (spaces.length === 0) {
        set({
          spaces: [],
          activeSpaceKey: '',
          combinedMode: false,
          combinedSpacesIncluded: [],
          flatItems: [],
          treeItems: [],
          totalCount: 0,
          totalRollupHours: 0,
          worklogs: [],
          activeTicketId: null,
        });
        return;
      }
      const currentKey = get().activeSpaceKey;
      const spaceKey = spaces.some((s) => s.key === currentKey)
        ? currentKey
        : spaces[0].key;
      if (spaceKey !== currentKey) {
        localStorage.setItem('permaplan_space', spaceKey);
      }

      if (get().combinedMode) {
        const [combinedRes, schema] = await Promise.all([
          api.getCombinedItems({
            group_id: get().combinedGroupId || undefined,
          }),
          api.getSpaceSchema(spaceKey),
        ]);
        const flatList =
          combinedRes.flat && combinedRes.flat.length > 0
            ? combinedRes.flat
            : combinedRes.items || [];
        const hasNestedTree =
          combinedRes.items.length > 0 &&
          combinedRes.items.some((it) => it.children && it.children.length > 0);
        const treeList = hasNestedTree
          ? combinedRes.items
          : buildTreeFromFlat(flatList);
        const rollupSum = flatList.reduce(
          (acc, it) => acc + Number(it.direct_hours || 0),
          0
        );
        set((s) => ({
          spaces,
          activeSpaceKey: spaceKey,
          schema,
          combinedSpacesIncluded:
            combinedRes.spaces_included.length > 0
              ? combinedRes.spaces_included
              : spaces,
          combinedConflictsSummary: combinedRes.conflicts_summary ?? null,
          flatItems: flatList,
          treeItems: treeList,
          totalCount: flatList.length,
          totalRollupHours: Number(rollupSum.toFixed(2)),
          drawerRefreshTick: s.drawerRefreshTick + 1,
          lastSsePulse: Date.now(),
        }));
        void get().loadFinOpsStatus();
        return;
      }

      const [schemaRes, itemsRes, overviewRes, wlRes] = await Promise.allSettled([
        api.getSpaceSchema(spaceKey),
        api.getItems(spaceKey),
        api.getOverview(spaceKey),
        api.getWorklogs(spaceKey),
      ]);
      set((s) => {
        const nextFlat =
          itemsRes.status === 'fulfilled' ? itemsRes.value.flat_items : s.flatItems;
        const nextTree =
          itemsRes.status === 'fulfilled'
            ? itemsRes.value.tree_items.length > 0
              ? itemsRes.value.tree_items
              : buildTreeFromFlat(itemsRes.value.flat_items)
            : s.treeItems;
        return {
          spaces,
          activeSpaceKey: spaceKey,
          schema: schemaRes.status === 'fulfilled' ? schemaRes.value : s.schema,
          flatItems: nextFlat,
          treeItems: nextTree,
          totalCount:
            itemsRes.status === 'fulfilled' ? itemsRes.value.total_count : s.totalCount,
          totalRollupHours:
            itemsRes.status === 'fulfilled'
              ? itemsRes.value.total_rollup_hours
              : s.totalRollupHours,
          overview: overviewRes.status === 'fulfilled' ? overviewRes.value : s.overview,
          worklogs: wlRes.status === 'fulfilled' ? wlRes.value.worklogs : s.worklogs,
          drawerRefreshTick: s.drawerRefreshTick + 1,
          lastSsePulse: Date.now(),
        };
      });
      void get().loadFinOpsStatus();
    } catch {
      // ignore transient background error
    }
  },

  openSpaceSettings: async (spaceKey) => {
    const target = spaceKey.toUpperCase();
    if (get().combinedMode || get().activeSpaceKey !== target) {
      await get().switchSpace(target);
    }
    set({ activeView: 'space_settings' });
  },

  createSpace: async (payload) => {
    if (get().isOfflineFallback) {
      const created: Space = {
        id: `sp_${Date.now()}`,
        key: payload.key.toUpperCase(),
        name: payload.name,
        description: payload.description || '',
        my_role: 'main_admin',
        co_owners: payload.owner_email ? [payload.owner_email.toLowerCase()] : [],
      };
      set((s) => ({
        spaces: [...s.spaces, created],
        activeSpaceKey: created.key,
        isCreateSpaceModalOpen: false,
      }));
      get().pushToast(`Espaço ${created.key} — ${created.name} criado!`, 'success');
      return created;
    }

    try {
      const created = await api.createSpace(payload);
      const spaces = await api.getSpaces();
      set({ spaces, isCreateSpaceModalOpen: false });
      await get().switchSpace(created.key);
      get().pushToast(
        `Espaço "${created.name}" (${created.key}) criado com 7 status e 3 prioridades padrão!`,
        'success'
      );
      return created;
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? `HTTP ${err.status}: ${err.message}`
          : 'Erro ao criar novo espaço';
      get().pushToast(msg, 'error');
      return null;
    }
  },

  updateSpaceWorkflow: async (spaceKey, payload) => {
    try {
      const res = await api.updateSpaceWorkflow(spaceKey, payload);
      set((s) => ({
        schema: {
          ...s.schema,
          workflow: res.workflow,
        },
      }));
      await get().loadSpaceData();
      get().pushToast('Regras de workflow do espaço atualizadas!', 'success');
      return true;
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? `HTTP ${err.status}: ${err.message}`
          : 'Erro ao salvar workflow do espaço';
      get().pushToast(msg, 'error');
      return false;
    }
  },

  deleteSpace: async (spaceKey) => {
    if (get().isOfflineFallback) {
      const next = get().spaces.filter((s) => s.key !== spaceKey);
      set({
        spaces: next,
        activeSpaceKey: next[0]?.key || '',
      });
      get().pushToast(`Espaço ${spaceKey} arquivado.`, 'info');
      return true;
    }

    try {
      await api.deleteSpace(spaceKey);
      await get().bootstrap();
      get().pushToast(`Espaço ${spaceKey} arquivado com sucesso.`, 'info');
      return true;
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? `HTTP ${err.status}: ${err.message}`
          : 'Erro ao arquivar espaço';
      get().pushToast(msg, 'error');
      return false;
    }
  },

  getSpaceMembers: async (spaceKey) => {
    if (get().isOfflineFallback) {
      return {
        space_key: spaceKey,
        my_role: get().currentUser.is_main_admin ? 'main_admin' : 'space_admin',
        main_admins: FALLBACK_USERS.filter((u) => u.is_main_admin),
        members: FALLBACK_SPACE_MEMBERS.filter((m) => m.space_key === spaceKey),
      };
    }
    return api.getSpaceMembers(spaceKey);
  },

  addSpaceMember: async (spaceKey, payload) => {
    try {
      await api.addSpaceMember(spaceKey, payload);
      const meRes = await api.getMe().catch(() => null);
      if (meRes?.users_directory) {
        set({ usersDirectory: meRes.users_directory });
      }
      await get().refreshWorkspaceSilently();
      get().pushToast(
        `Acesso concedido para ${payload.email} (${payload.space_role})!`,
        'success'
      );
      return true;
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? `HTTP ${err.status}: ${err.message}`
          : 'Erro ao delegar membro no espaço';
      get().pushToast(msg, 'error');
      return false;
    }
  },

  updateSpaceMember: async (spaceKey, memberId, spaceRole) => {
    try {
      await api.updateSpaceMember(spaceKey, memberId, spaceRole);
      await get().refreshWorkspaceSilently();
      get().pushToast('Papel do membro atualizado no espaço!', 'success');
      return true;
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? `HTTP ${err.status}: ${err.message}`
          : 'Erro ao atualizar papel no espaço';
      get().pushToast(msg, 'error');
      return false;
    }
  },

  removeSpaceMember: async (spaceKey, memberId) => {
    try {
      await api.removeSpaceMember(spaceKey, memberId);
      await get().refreshWorkspaceSilently();
      get().pushToast('Acesso ao espaço revogado.', 'info');
      return true;
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? `HTTP ${err.status}: ${err.message}`
          : 'Erro ao remover membro do espaço';
      get().pushToast(msg, 'error');
      return false;
    }
  },

  setActiveView: (view) => set({ activeView: view }),
  setGlobalSearch: (q) => set({ globalSearch: q }),
  setKanbanAssigneeFilter: (userId) => set({ kanbanAssigneeFilter: userId }),
  setKanbanGroupBy: (groupBy) => set({ kanbanGroupBy: groupBy }),
  setGanttZoom: (zoom) => set({ ganttZoom: zoom }),

  openTicketDrawer: (itemIdOrCode) => {
    const found = get().flatItems.find(
      (i) => i.id === itemIdOrCode || i.code === itemIdOrCode
    );
    set({ activeTicketId: found ? found.id : itemIdOrCode });
  },

  closeTicketDrawer: () => set({ activeTicketId: null }),
  openCreateModal: (prefill) => set({ createModalPrefill: prefill || {} }),
  closeCreateModal: () => set({ createModalPrefill: null }),
  setCopilotOpen: (open) => set({ isCopilotOpen: open }),
  setAiEpicModalOpen: (open) => set({ isAiEpicModalOpen: open }),
  setAdminModalOpen: (open) => set({ isAdminModalOpen: open }),
  setSpacePermissionsModalOpen: (open) =>
    set({ isSpacePermissionsModalOpen: open }),
  setCreateSpaceModalOpen: (open) => set({ isCreateSpaceModalOpen: open }),
  setPrioritiesModalOpen: (open) => set({ isPrioritiesModalOpen: open }),
  setLoginModalOpen: (open) => set({ isLoginModalOpen: open }),
  setNewStatusModalOpen: (open, editing = null) =>
    set({ isNewStatusModalOpen: open, editingStatus: editing }),
  setNewFieldModalOpen: (open) => set({ isNewFieldModalOpen: open }),
  setFinOpsModalOpen: (open) => set({ isFinOpsModalOpen: open }),
  cancelPendingBlocked: () => set({ pendingBlocked: null }),

  createWorkItem: async (payload) => {
    const spaceKey = get().activeSpaceKey;
    const today = getTodayBrtYmd();
    const enrichedPayload = {
      ...payload,
      start_date: payload.start_date || today,
      due_date: payload.due_date || payload.start_date || today,
    };

    if (get().isOfflineFallback) {
      const nextNum = 300 + get().flatItems.length;
      const parent = enrichedPayload.parent_id
        ? get().flatItems.find((x) => x.id === enrichedPayload.parent_id)
        : undefined;
      const assignee =
        get().usersDirectory.find((u) => u.id === enrichedPayload.assignee_id) ||
        get().currentUser;
      const created: WorkItem = {
        id: `wi_local_${Date.now()}`,
        space_key: spaceKey,
        code: `${spaceKey}-${nextNum}`,
        parent_id: enrichedPayload.parent_id ?? null,
        parent_code: parent?.code || '',
        parent_title: parent?.title || '',
        level: parent ? Math.min(2, parent.level + 1) : 0,
        item_type: enrichedPayload.item_type,
        title: enrichedPayload.title,
        description: enrichedPayload.description || '',
        area: enrichedPayload.area || assignee.area || 'Dados & IA',
        assignee_id: assignee.id,
        assignee_name: assignee.name,
        assignee_initials: assignee.initials,
        status: enrichedPayload.status || get().schema.statuses[0]?.key || 'BACKLOG',
        priority:
          enrichedPayload.priority ||
          get().schema.priorities.find((p) => p.key === 'medium')?.key ||
          get().schema.priorities[0]?.key ||
          'medium',
        lexorank: (get().flatItems.length + 1) * 100,
        start_date: enrichedPayload.start_date,
        due_date: enrichedPayload.due_date,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        estimated_hours: Number(enrichedPayload.estimated_hours ?? 8),
        direct_hours: Number(enrichedPayload.direct_hours ?? 0),
        allocated_hours: Number(enrichedPayload.direct_hours ?? 0),
        sla_target_hours: Number(enrichedPayload.sla_target_hours ?? 24),
        active_business_mins: 0,
        blocked_business_mins: 0,
        sla_status: 'on_track',
        blocked_reason: '',
        custom_values: enrichedPayload.custom_values || {},
        dependencies: enrichedPayload.dependencies || [],
        progress_breakdown: {
          done_pct: 0,
          active_pct: 0,
          todo_pct: 0,
          children_count: 0,
        },
        children: [],
      };
      const nextFlat = [...get().flatItems, created];
      set({
        flatItems: nextFlat,
        treeItems: buildTreeFromFlat(nextFlat),
        totalCount: nextFlat.length,
      });
      get().pushToast(`Ticket ${created.code} criado com sucesso!`, 'success');
      return created;
    }

    try {
      const created = await api.createItem(spaceKey, enrichedPayload);
      // Atualização imediata no estado local (zero necessidade de F5 mesmo se SSE oscilar)
      set((s) => {
        const shouldShowInCurrentView =
          s.combinedMode || created.space_key === s.activeSpaceKey;
        if (!shouldShowInCurrentView) return s;
        const alreadyExists = s.flatItems.some((it) => it.id === created.id);
        const nextFlat = alreadyExists
          ? s.flatItems.map((it) => (it.id === created.id ? created : it))
          : [...s.flatItems, created];
        const nextRollup = nextFlat.reduce(
          (acc, it) => acc + Number(it.direct_hours || 0),
          0
        );
        return {
          flatItems: nextFlat,
          treeItems: buildTreeFromFlat(nextFlat),
          totalCount: nextFlat.length,
          totalRollupHours: Number(nextRollup.toFixed(2)),
        };
      });
      void get().refreshWorkspaceSilently();
      get().pushToast(`Ticket ${created.code} criado com sucesso!`, 'success');
      return created;
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? `HTTP ${err.status}: ${err.message}`
          : 'Erro ao criar ticket';
      get().pushToast(msg, 'error');
      return null;
    }
  },

  updateWorkItem: async (itemId, patch, silent = false) => {
    const prevFlat = get().flatItems;
    const nextOptimistic = prevFlat.map((it) => {
      if (it.id !== itemId) return it;
      const updated = { ...it, ...(patch as Partial<WorkItem>) };
      if (typeof patch.assignee_id === 'string') {
        const usr = get().usersDirectory.find((u) => u.id === patch.assignee_id);
        if (usr) {
          updated.assignee_name = usr.name;
          updated.assignee_initials = usr.initials;
        }
      }
      if (typeof patch.direct_hours === 'number' && it.children.length === 0) {
        updated.allocated_hours = patch.direct_hours;
      }
      return updated;
    });
    set({
      flatItems: nextOptimistic,
      treeItems: buildTreeFromFlat(nextOptimistic),
    });

    if (get().isOfflineFallback) {
      if (!silent) get().pushToast('Ticket atualizado.', 'success');
      return true;
    }

    try {
      await api.patchItem(itemId, patch);
      await get().refreshWorkspaceSilently();
      if (!silent) get().pushToast('Alteração salva em tempo real.', 'success');
      return true;
    } catch (err) {
      set({ flatItems: prevFlat, treeItems: buildTreeFromFlat(prevFlat) });
      const msg =
        err instanceof ApiError
          ? `HTTP ${err.status}: ${err.message}`
          : 'Falha ao atualizar ticket';
      get().pushToast(msg, 'error');
      return false;
    }
  },

  requestStatusTransition: async (item, targetStatusKey, extraPatch) => {
    if (item.status === targetStatusKey && !extraPatch) return;
    const statusDef = get().schema.statuses.find(
      (s) => s.key === targetStatusKey
    );
    if (statusDef?.requires_note && item.status !== targetStatusKey) {
      set({
        pendingBlocked: {
          itemId: item.id,
          itemCode: item.code,
          targetStatus: targetStatusKey,
          statusLabel: statusDef.label,
          extraPatch,
        },
      });
      return;
    }
    await get().updateWorkItem(item.id, {
      status: targetStatusKey,
      ...(extraPatch || {}),
    });
  },

  confirmBlockedTransition: async (note) => {
    const pending = get().pendingBlocked;
    if (!pending) return;
    const ok = await get().updateWorkItem(pending.itemId, {
      status: pending.targetStatus,
      note,
      blocked_reason: note,
      ...(pending.extraPatch || {}),
    });
    if (ok) {
      set({ pendingBlocked: null });
      get().pushToast(
        `${pending.itemCode} movido para ${pending.statusLabel} (SLA pausado / registrado no Ledger).`,
        'warning'
      );
    }
  },

  archiveWorkItem: async (itemId) => {
    if (get().isOfflineFallback) {
      const next = get().flatItems.filter((x) => x.id !== itemId);
      set({
        flatItems: next,
        treeItems: buildTreeFromFlat(next),
        activeTicketId:
          get().activeTicketId === itemId ? null : get().activeTicketId,
      });
      get().pushToast('Ticket arquivado.', 'info');
      return true;
    }
    try {
      await api.deleteItem(itemId);
      if (get().activeTicketId === itemId) set({ activeTicketId: null });
      await get().refreshWorkspaceSilently();
      get().pushToast('Ticket arquivado com sucesso.', 'info');
      return true;
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? `HTTP ${err.status}: ${err.message}`
          : 'Erro ao arquivar ticket';
      get().pushToast(msg, 'error');
      return false;
    }
  },

  createNoCodeStatus: async (payload) => {
    const spaceKey = get().activeSpaceKey;
    if (get().isOfflineFallback) {
      const st: StatusDef = {
        ...payload,
        id: `st_${Date.now()}`,
        position: (get().schema.statuses.length + 1) * 100,
      };
      set((s) => ({
        schema: { ...s.schema, statuses: [...s.schema.statuses, st] },
      }));
      get().pushToast(`Etapa "${payload.label}" adicionada!`, 'success');
      return true;
    }
    try {
      await api.createStatus(spaceKey, payload);
      await get().refreshWorkspaceSilently();
      get().pushToast(
        `Nova etapa No-Code "${payload.label}" criada!`,
        'success'
      );
      return true;
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? `HTTP ${err.status}: ${err.message}`
          : 'Erro ao criar etapa';
      get().pushToast(msg, 'error');
      return false;
    }
  },

  updateNoCodeStatus: async (statusId, patch) => {
    const spaceKey = get().activeSpaceKey;
    if (get().isOfflineFallback) {
      set((s) => ({
        schema: {
          ...s.schema,
          statuses: s.schema.statuses.map((st) =>
            st.id === statusId ? { ...st, ...patch } : st
          ),
        },
      }));
      get().pushToast('Etapa atualizada!', 'success');
      return true;
    }
    try {
      await api.updateStatus(spaceKey, statusId, patch);
      await get().refreshWorkspaceSilently();
      get().pushToast('Regra de etapa/SLA atualizada!', 'success');
      return true;
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? `HTTP ${err.status}: ${err.message}`
          : 'Erro ao atualizar etapa';
      get().pushToast(msg, 'error');
      return false;
    }
  },

  reorderNoCodeStatuses: async (orderedIds) => {
    const prev = get().schema.statuses;
    const byId = new Map(prev.map((s) => [s.id, s]));
    const reordered = orderedIds
      .map((id, i) => {
        const s = byId.get(id);
        return s ? { ...s, position: (i + 1) * 100 } : null;
      })
      .filter(Boolean) as StatusDef[];
    set((s) => ({ schema: { ...s.schema, statuses: reordered } }));

    if (get().isOfflineFallback) return;
    try {
      await api.reorderStatuses(get().activeSpaceKey, orderedIds);
      get().pushToast('Ordem das colunas salva!', 'success');
    } catch (err) {
      set((s) => ({ schema: { ...s.schema, statuses: prev } }));
      const msg =
        err instanceof ApiError
          ? `HTTP ${err.status}: ${err.message}`
          : 'Permissão insuficiente para reordenar colunas';
      get().pushToast(msg, 'error');
    }
  },

  deleteStatus: async (spaceKey, statusId) => {
    const statuses = get().schema.statuses;
    if (statuses.length <= 1) {
      get().pushToast('O espaço deve manter ao menos 1 coluna de status.', 'warning');
      return false;
    }
    if (get().isOfflineFallback) {
      const removed = statuses.find((x) => x.id === statusId);
      const remaining = statuses.filter((x) => x.id !== statusId);
      const fallbackKey = remaining[0].key;
      const nextFlat = get().flatItems.map((it) =>
        removed && it.status === removed.key ? { ...it, status: fallbackKey } : it
      );
      set((s) => ({
        schema: { ...s.schema, statuses: remaining },
        flatItems: nextFlat,
        treeItems: buildTreeFromFlat(nextFlat),
      }));
      get().pushToast('Coluna de status removida.', 'info');
      return true;
    }
    try {
      await api.deleteStatus(spaceKey, statusId);
      await get().refreshWorkspaceSilently();
      get().pushToast(
        'Coluna de status excluída (eventuais cards migrados para a 1ª etapa).',
        'info'
      );
      return true;
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? `HTTP ${err.status}: ${err.message}`
          : 'Erro ao excluir coluna de status';
      get().pushToast(msg, 'error');
      return false;
    }
  },

  createPriority: async (spaceKey, payload) => {
    if (get().isOfflineFallback) {
      const key =
        payload.key ||
        payload.label
          .trim()
          .toLowerCase()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/[^a-z0-9]+/g, '_');
      const created: PriorityDef = {
        id: `pr_${Date.now()}`,
        key,
        label: payload.label.trim(),
        color: payload.color,
        position: (get().schema.priorities.length + 1) * 100,
      };
      set((s) => ({
        schema: { ...s.schema, priorities: [...s.schema.priorities, created] },
      }));
      get().pushToast(`Prioridade "${created.label}" criada!`, 'success');
      return true;
    }
    try {
      await api.createPriority(spaceKey, payload);
      await get().refreshWorkspaceSilently();
      get().pushToast(`Prioridade "${payload.label}" criada!`, 'success');
      return true;
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? `HTTP ${err.status}: ${err.message}`
          : 'Erro ao criar prioridade';
      get().pushToast(msg, 'error');
      return false;
    }
  },

  updatePriority: async (spaceKey, priorityId, patch) => {
    if (get().isOfflineFallback) {
      set((s) => ({
        schema: {
          ...s.schema,
          priorities: s.schema.priorities.map((p) =>
            p.id === priorityId ? { ...p, ...patch } : p
          ),
        },
      }));
      get().pushToast('Prioridade atualizada!', 'success');
      return true;
    }
    try {
      await api.updatePriority(spaceKey, priorityId, patch);
      await get().refreshWorkspaceSilently();
      get().pushToast('Prioridade atualizada!', 'success');
      return true;
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? `HTTP ${err.status}: ${err.message}`
          : 'Erro ao atualizar prioridade';
      get().pushToast(msg, 'error');
      return false;
    }
  },

  reorderPriorities: async (spaceKey, orderedIds) => {
    const prev = get().schema.priorities;
    const byId = new Map(prev.map((p) => [p.id, p]));
    const next = orderedIds
      .map((id, i) => {
        const p = byId.get(id);
        return p ? { ...p, position: (i + 1) * 100 } : null;
      })
      .filter(Boolean) as PriorityDef[];
    set((s) => ({ schema: { ...s.schema, priorities: next } }));

    if (get().isOfflineFallback) return;
    try {
      await api.reorderPriorities(spaceKey, orderedIds);
      get().pushToast('Ordem das prioridades salva!', 'success');
    } catch (err) {
      set((s) => ({ schema: { ...s.schema, priorities: prev } }));
      const msg =
        err instanceof ApiError
          ? `HTTP ${err.status}: ${err.message}`
          : 'Erro ao reordenar prioridades';
      get().pushToast(msg, 'error');
    }
  },

  deletePriority: async (spaceKey, priorityId) => {
    const priorities = get().schema.priorities;
    if (priorities.length <= 1) {
      get().pushToast('O espaço deve manter ao menos 1 prioridade.', 'warning');
      return false;
    }
    if (get().isOfflineFallback) {
      const removed = priorities.find((p) => p.id === priorityId);
      const remaining = priorities.filter((p) => p.id !== priorityId);
      const fallbackKey = remaining[0].key;
      const nextFlat = get().flatItems.map((it) =>
        removed && it.priority === removed.key ? { ...it, priority: fallbackKey } : it
      );
      set((s) => ({
        schema: { ...s.schema, priorities: remaining },
        flatItems: nextFlat,
        treeItems: buildTreeFromFlat(nextFlat),
      }));
      get().pushToast('Prioridade removida.', 'info');
      return true;
    }
    try {
      await api.deletePriority(spaceKey, priorityId);
      await get().refreshWorkspaceSilently();
      get().pushToast(
        'Prioridade excluída (cards migrados para a 1ª prioridade restante).',
        'info'
      );
      return true;
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? `HTTP ${err.status}: ${err.message}`
          : 'Erro ao excluir prioridade';
      get().pushToast(msg, 'error');
      return false;
    }
  },

  createNoCodeField: async (payload) => {
    const spaceKey = get().activeSpaceKey;
    if (get().isOfflineFallback) {
      const cf: CustomFieldDef = {
        ...payload,
        id: `cf_${Date.now()}`,
        position: (get().schema.custom_fields.length + 1) * 100,
      };
      set((s) => ({
        schema: {
          ...s.schema,
          custom_fields: [...s.schema.custom_fields, cf],
        },
      }));
      get().pushToast(
        `Coluna/Campo "${payload.label}" adicionado ao Grid e Ticket Studio!`,
        'success'
      );
      return true;
    }
    try {
      await api.createCustomField(spaceKey, payload);
      await get().refreshWorkspaceSilently();
      get().pushToast(
        `Campo No-Code "${payload.label}" disponível no Grid e Ticket Studio!`,
        'success'
      );
      return true;
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? `HTTP ${err.status}: ${err.message}`
          : 'Erro ao criar campo customizado';
      get().pushToast(msg, 'error');
      return false;
    }
  },

  reorderNoCodeFields: async (orderedIds) => {
    const prev = get().schema.custom_fields;
    const byId = new Map(prev.map((f) => [f.id, f]));
    const next = orderedIds
      .map((id, i) => {
        const f = byId.get(id);
        return f ? { ...f, position: (i + 1) * 100 } : null;
      })
      .filter(Boolean) as CustomFieldDef[];
    set((s) => ({ schema: { ...s.schema, custom_fields: next } }));

    if (get().isOfflineFallback) return;
    try {
      await api.reorderCustomFields(get().activeSpaceKey, orderedIds);
    } catch (err) {
      set((s) => ({ schema: { ...s.schema, custom_fields: prev } }));
      const msg =
        err instanceof ApiError
          ? `HTTP ${err.status}: ${err.message}`
          : 'Erro ao reordenar campos';
      get().pushToast(msg, 'error');
    }
  },

  deleteCustomField: async (spaceKey, fieldId) => {
    if (get().isOfflineFallback) {
      set((s) => ({
        schema: {
          ...s.schema,
          custom_fields: s.schema.custom_fields.filter((f) => f.id !== fieldId),
        },
      }));
      get().pushToast('Campo customizado removido.', 'info');
      return true;
    }
    try {
      await api.deleteCustomField(spaceKey, fieldId);
      await get().refreshWorkspaceSilently();
      get().pushToast('Coluna/campo customizado excluído do espaço.', 'info');
      return true;
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? `HTTP ${err.status}: ${err.message}`
          : 'Erro ao excluir campo customizado';
      get().pushToast(msg, 'error');
      return false;
    }
  },

  saveOverviewOrder: async (order) => {
    const prev = get().overview.widget_order;
    set((s) => ({ overview: { ...s.overview, widget_order: order } }));
    if (get().isOfflineFallback) {
      get().pushToast('Layout da aba Resumo salvo!', 'success');
      return;
    }
    try {
      await api.saveOverviewLayout(get().activeSpaceKey, order);
      get().pushToast('Layout da aba Resumo persistido!', 'success');
    } catch (err) {
      set((s) => ({ overview: { ...s.overview, widget_order: prev } }));
      const msg =
        err instanceof ApiError
          ? `HTTP ${err.status}: ${err.message}`
          : 'Erro ao salvar layout';
      get().pushToast(msg, 'error');
    }
  },

  loadWorklogs: async (assigneeId) => {
    if (get().isOfflineFallback || !get().activeSpaceKey) return;
    try {
      const res = await api.getWorklogs(get().activeSpaceKey, assigneeId);
      set({ worklogs: res.worklogs });
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Erro ao carregar PermaTrack';
      get().pushToast(msg, 'error');
    }
  },

  generateAiWorklogs: async (assigneeId, targetDate) => {
    if (get().isOfflineFallback) {
      get().pushToast(
        '✨ Rascunhos IA gerados a partir do Ledger (Modo Preview Local)!',
        'success'
      );
      return;
    }
    try {
      await api.generateWorklogDrafts(
        get().activeSpaceKey,
        assigneeId,
        targetDate
      );
      await get().refreshWorkspaceSilently();
      get().pushToast(
        '✨ Horas úteis extraídas (N0) & Justificativas geradas pela IA!',
        'success'
      );
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? `HTTP ${err.status}: ${err.message}`
          : 'Erro ao gerar rascunhos IA';
      get().pushToast(msg, 'error');
    }
  },

  confirmOrApproveWorklog: async (
    worklogId,
    allocatedHours,
    finalJustification,
    status
  ) => {
    if (get().isOfflineFallback) {
      set((s) => ({
        worklogs: s.worklogs.map((w) =>
          w.id === worklogId
            ? {
                ...w,
                allocated_hours: allocatedHours,
                final_justification: finalJustification,
                approval_status: status,
              }
            : w
        ),
      }));
      get().pushToast(
        status === 'approved_by_manager'
          ? '🛡️ Apontamento aprovado pela gestão!'
          : '✓ Horas confirmadas 1-Click!',
        'success'
      );
      return;
    }
    try {
      await api.patchWorklog(worklogId, {
        allocated_hours: allocatedHours,
        final_justification: finalJustification,
        approval_status: status,
      });
      await get().refreshWorkspaceSilently();
      get().pushToast(
        status === 'approved_by_manager'
          ? '🛡️ Horas homologadas pelo Gestor e sincronizadas no Ticket!'
          : '✓ Horas confirmadas em 1-Click e sincronizadas no Ticket!',
        'success'
      );
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? `HTTP ${err.status}: ${err.message}`
          : 'Falha ao atualizar apontamento';
      get().pushToast(msg, 'error');
    }
  },
}));
