import React, { useEffect, useState } from 'react';
import { apiUrl } from './api/client';
import {
  BarChart3,
  CalendarRange,
  Clock,
  FolderPlus,
  KanbanSquare,
  RefreshCw,
  Settings,
  ShieldCheck,
  Table2,
  X,
} from 'lucide-react';
import {
  BlockedReasonModal,
  CreateSpaceModal,
  CreateTicketModal,
  GoogleWorkspaceAuthPanel,
  LoginModal,
  NoCodeFieldModal,
  NoCodePrioritiesModal,
  NoCodeStatusModal,
} from './components/ActionModals';
import { AdminPanelView } from './components/AdminPanelView';
import { AdminUsersModal } from './components/AdminUsersModal';
import { CopilotDrawer } from './components/CopilotDrawer';
import { FinOpsModal } from './components/FinOpsModal';
import { GridView } from './components/GridView';
import { KanbanView } from './components/KanbanView';
import { MobileBottomNav } from './components/MobileBottomNav';
import { OverviewView } from './components/OverviewView';
import { PermaTrackView } from './components/PermaTrackView';
import { ProjectGanttView } from './components/ProjectGanttView';
import { PwaInstallBanner } from './components/PwaInstallBanner';
import { Sidebar } from './components/Sidebar';
import { SpacePermissionsModal } from './components/SpacePermissionsModal';
import { SpaceSettingsView } from './components/SpaceSettingsView';
import { TicketDrawer } from './components/TicketDrawer';
import { Topbar } from './components/Topbar';
import { useAppStore } from './store/useAppStore';
import type { ViewMode } from './types/contract';
import {
  canCustomizeSpaceRole,
  canManageMembersRole,
  formatHours,
  resolveEffectiveSpaceRole,
} from './utils/format';

const VIEW_TITLES: Record<ViewMode, string> = {
  overview: 'Gestão de Projetos · Resumo & SLA',
  kanban: 'Quadro Kanban',
  grid: 'Grid Hierárquico de Atividades',
  project: 'Project · Cronograma Integrado',
  permatrack: 'PermaTrack · Alocação de Horas',
  space_settings: 'Configuração do Espaço',
  admin: 'Painel Admin · Usuários & Permissões',
};

const MODE_TABS: { id: ViewMode; label: string; icon: React.ReactNode }[] = [
  { id: 'overview', label: 'Resumo', icon: <BarChart3 size={14} /> },
  { id: 'kanban', label: 'Quadro Kanban', icon: <KanbanSquare size={14} /> },
  { id: 'grid', label: 'Grid', icon: <Table2 size={14} /> },
  { id: 'project', label: 'Project', icon: <CalendarRange size={14} /> },
  { id: 'permatrack', label: 'PermaTrack', icon: <Clock size={14} /> },
];

export const App: React.FC = () => {
  const bootstrap = useAppStore((s) => s.bootstrap);
  const refreshWorkspaceSilently = useAppStore(
    (s) => s.refreshWorkspaceSilently
  );
  const setSseStatus = useAppStore((s) => s.setSseStatus);

  const isAuthenticated = useAppStore((s) => s.isAuthenticated);
  const loadingInitial = useAppStore((s) => s.loadingInitial);
  const bootstrapError = useAppStore((s) => s.bootstrapError);
  const currentUser = useAppStore((s) => s.currentUser);
  const spaces = useAppStore((s) => s.spaces);
  const activeSpaceKey = useAppStore((s) => s.activeSpaceKey);
  const schema = useAppStore((s) => s.schema);
  const combinedMode = useAppStore((s) => s.combinedMode);
  const combinedGroupId = useAppStore((s) => s.combinedGroupId);
  const combinedSpacesIncluded = useAppStore((s) => s.combinedSpacesIncluded);
  const combinedConflictsSummary = useAppStore(
    (s) => s.combinedConflictsSummary
  );
  const orgGroups = useAppStore((s) => s.orgGroups);

  const activeView = useAppStore((s) => s.activeView);
  const setActiveView = useAppStore((s) => s.setActiveView);
  const totalCount = useAppStore((s) => s.totalCount);
  const totalRollupHours = useAppStore((s) => s.totalRollupHours);
  const setLoginModalOpen = useAppStore((s) => s.setLoginModalOpen);
  const setCreateSpaceModalOpen = useAppStore(
    (s) => s.setCreateSpaceModalOpen
  );
  const toasts = useAppStore((s) => s.toasts);
  const dismissToast = useAppStore((s) => s.dismissToast);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('permaplan_sidebar_collapsed_v1') === '1';
    } catch {
      return false;
    }
  });
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('permaplan_sidebar_width_v1'));
      if (Number.isFinite(saved) && saved >= 180 && saved <= 460) {
        return saved;
      }
    } catch {
      // ignore storage restrictions
    }
    return 244;
  });
  const [isResizingSidebar, setIsResizingSidebar] = useState(false);

  const toggleSidebar = () => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('permaplan_sidebar_collapsed_v1', next ? '1' : '0');
      } catch {
        // ignore storage restrictions
      }
      return next;
    });
  };

  const handleStartResizeSidebar = (e: React.PointerEvent<HTMLDivElement>) => {
    if (sidebarCollapsed || e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = sidebarWidth;
    setIsResizingSidebar(true);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const onMove = (ev: PointerEvent) => {
      const next = Math.min(460, Math.max(180, Math.round(startWidth + (ev.clientX - startX))));
      setSidebarWidth(next);
    };
    const onUp = (ev: PointerEvent) => {
      const finalWidth = Math.min(460, Math.max(180, Math.round(startWidth + (ev.clientX - startX))));
      setSidebarWidth(finalWidth);
      setIsResizingSidebar(false);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      try {
        localStorage.setItem('permaplan_sidebar_width_v1', String(finalWidth));
      } catch {
        // ignore storage restrictions
      }
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const emailLower = (currentUser.email || '').toLowerCase();
  const isMainAdmin =
    Boolean(currentUser.is_main_admin) ||
    emailLower === 'vinicius.pinheiro@grupopermaneo.com.br' ||
    emailLower === 'guilherme.pandur@grupopermaneo.com.br';

  // Initial load once on mount
  useEffect(() => {
    bootstrap();
  }, [bootstrap]);

  // Live EventSource (/api/events) gated on authentication + visibility/polling fallback for multi-user real-time sync
  useEffect(() => {
    if (!isAuthenticated) {
      setSseStatus(false);
      return;
    }

    let es: EventSource | null = null;
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let unmounted = false;

    const triggerSync = () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        void refreshWorkspaceSilently();
      }, 100);
    };

    const connectSse = () => {
      if (unmounted) return;
      try {
        es?.close();
        es = new EventSource(apiUrl('/api/events'), { withCredentials: true });
        es.onopen = () => {
          setSseStatus(true);
        };
        es.onmessage = (ev) => {
          setSseStatus(true);
          try {
            const payload = JSON.parse(ev.data);
            if (payload && payload.type && payload.type !== 'connected') {
              triggerSync();
            }
          } catch {
            triggerSync();
          }
        };
        [
          'item_created',
          'item_updated',
          'item_deleted',
          'schema_updated',
          'worklog_updated',
          'space_updated',
          'members_updated',
        ].forEach((evt) => {
          es?.addEventListener(evt, () => triggerSync());
        });
        es.onerror = () => {
          setSseStatus(false);
          es?.close();
          if (!unmounted) {
            reconnectTimer = setTimeout(connectSse, 3000);
          }
        };
      } catch {
        setSseStatus(false);
      }
    };

    connectSse();

    const onFocusOrVisible = () => {
      if (document.visibilityState === 'visible') {
        void refreshWorkspaceSilently();
        if (!es || es.readyState === EventSource.CLOSED) {
          connectSse();
        }
      }
    };
    window.addEventListener('focus', onFocusOrVisible);
    window.addEventListener('online', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);

    // Fallback periódico leve (8s) apenas com aba visível: garante sync instantâneo mesmo se Cloud Run escalar >1 instância
    const pollTimer = setInterval(() => {
      if (document.visibilityState === 'visible') {
        void refreshWorkspaceSilently();
      }
    }, 8000);

    return () => {
      unmounted = true;
      if (debounceTimer) clearTimeout(debounceTimer);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      clearInterval(pollTimer);
      window.removeEventListener('focus', onFocusOrVisible);
      window.removeEventListener('online', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
      es?.close();
    };
  }, [isAuthenticated, refreshWorkspaceSilently, setSseStatus]);

  const renderToasts = () =>
    toasts.length > 0 && (
      <div className="pm-toast-stack" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`pm-toast ${t.tone}`}>
            <span>{t.message}</span>
            <button
              type="button"
              onClick={() => dismissToast(t.id)}
              style={{
                border: 0,
                background: 'transparent',
                color: 'inherit',
                cursor: 'pointer',
                padding: 0,
                display: 'inline-flex',
              }}
            >
              <X size={13} />
            </button>
          </div>
        ))}
      </div>
    );

  // TELA PRINCIPAL DE LOGIN GOOGLE WORKSPACE (QUANDO DESLOGADO)
  if (!isAuthenticated) {
    if (import.meta.env.VITE_SSO_ONLY === 'true') {
      const portalBase = (
        import.meta.env.VITE_PORTAL_URL || 'https://permahub.com.br'
      ).replace(/\/+$/, '');
      const ssoEntryUrl = `${portalBase}/modulos/perma-plan/entrar`;
      if (!loadingInitial) {
        window.location.replace(ssoEntryUrl);
      }
      return (
        <div
          style={{
            minHeight: '100vh',
            width: '100vw',
            background: 'var(--bg-deep)',
            display: 'grid',
            placeItems: 'center',
            padding: 24,
          }}
        >
          <div
            style={{
              width: '100%',
              maxWidth: 420,
              background: 'var(--surface)',
              borderRadius: 16,
              border: '1px solid var(--border)',
              padding: '28px 26px',
              textAlign: 'center',
            }}
          >
            <img
              src={`${import.meta.env.BASE_URL}brand/logo.svg`}
              alt="Grupo Permaneo"
              style={{ height: 32, marginBottom: 14 }}
            />
            <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 6 }}>
              {loadingInitial
                ? 'Validando sessão do PermaPlan...'
                : 'Redirecionando para autenticação no Portal PermaHub...'}
            </div>
            <p style={{ fontSize: 12.5, color: 'var(--muted)', marginBottom: 16 }}>
              O acesso ao PermaPlan é autenticado automaticamente pela sua conta do Portal.
            </p>
            <a
              href={ssoEntryUrl}
              className="pm-btn pm-btn-primary"
              style={{ textDecoration: 'none', width: '100%' }}
            >
              Continuar via Portal PermaHub
            </a>
          </div>
          {renderToasts()}
        </div>
      );
    }

    return (
      <div
        style={{
          minHeight: '100dvh',
          width: '100%',
          boxSizing: 'border-box',
          background: 'var(--bg-deep)',
          display: 'grid',
          placeItems: 'center',
          padding: 16,
        }}
      >
        <div
          className="pm-card"
          style={{
            width: '100%',
            maxWidth: 460,
            overflow: 'hidden',
            boxShadow: 'var(--shadow-lg)',
          }}
        >
          <div
            style={{
              background: '#051235',
              padding: '22px 26px',
              color: '#FFFFFF',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <img
              src="/brand/logo.svg"
              alt="Grupo Permaneo"
              style={{ width: 168, height: 'auto' }}
            />
            <div
              style={{
                fontSize: 11,
                fontWeight: 700,
                letterSpacing: 1.4,
                color: '#A5A8E8',
                textTransform: 'uppercase',
              }}
            >
              PERMAPLAN · PERMATRACK · GOOGLE WORKSPACE
            </div>
          </div>

          <div style={{ padding: '24px 26px' }}>
            <GoogleWorkspaceAuthPanel />
          </div>
        </div>
        {renderToasts()}
      </div>
    );
  }

  const activeSpaceObj =
    spaces.find((s) => s.key === activeSpaceKey) || schema.space;
  const activeCombinedGroup = combinedGroupId
    ? orgGroups.find((g) => g.id === combinedGroupId)
    : undefined;
  const hasNoDelegatedSpace = !loadingInitial && spaces.length === 0;
  const effectiveSpaceRole = resolveEffectiveSpaceRole(
    currentUser,
    schema,
    spaces,
    activeSpaceKey
  );
  const canCustomizeSpace = canCustomizeSpaceRole(effectiveSpaceRole);
  const canOpenAdminPanel =
    isMainAdmin || canManageMembersRole(effectiveSpaceRole);
  const visibleModeTabs = [
    ...MODE_TABS,
    ...(canCustomizeSpace
      ? [
          {
            id: 'space_settings' as ViewMode,
            label: 'Config. Espaço',
            icon: <Settings size={14} />,
          },
        ]
      : []),
    ...(canOpenAdminPanel
      ? [
          {
            id: 'admin' as ViewMode,
            label: 'Painel Admin',
            icon: <ShieldCheck size={14} />,
          },
        ]
      : []),
  ];

  return (
    <div
      className={`pm-app-shell ${sidebarCollapsed ? 'pm-sidebar-collapsed' : ''} ${
        isResizingSidebar ? 'pm-sidebar-resizing' : ''
      }`}
      style={
        { '--pm-sidebar-width': `${sidebarWidth}px` } as React.CSSProperties
      }
    >
      <Sidebar />

      {!sidebarCollapsed && (
        <div
          className={`pm-sidebar-resizer ${isResizingSidebar ? 'dragging' : ''}`}
          role="separator"
          aria-orientation="vertical"
          aria-label="Redimensionar barra lateral"
          title="Arraste para aumentar ou diminuir a barra lateral (duplo clique restaura padrão)"
          onPointerDown={handleStartResizeSidebar}
          onDoubleClick={() => {
            setSidebarWidth(244);
            try {
              localStorage.setItem('permaplan_sidebar_width_v1', '244');
            } catch {
              // ignore storage restrictions
            }
          }}
        />
      )}

      <div className="pm-main-col">
        <Topbar
          sidebarCollapsed={sidebarCollapsed}
          onToggleSidebar={toggleSidebar}
        />

        {/* ESTADO DE ERRO DE CONEXÃO / API (SEM FALLBACK SILENCIOSO) */}
        {bootstrapError ? (
          <main
            className="pm-viewport"
            style={{ display: 'grid', placeItems: 'center', padding: 24 }}
          >
            <div
              className="pm-card"
              style={{
                maxWidth: 520,
                width: '100%',
                padding: '30px 32px',
                textAlign: 'center',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: 14,
              }}
            >
              <div
                style={{
                  width: 48,
                  height: 48,
                  borderRadius: 12,
                  background: '#FEE2E2',
                  border: '1px solid #FECACA',
                  display: 'grid',
                  placeItems: 'center',
                  color: '#B91C1C',
                  fontWeight: 800,
                  fontSize: 20,
                }}
              >
                !
              </div>
              <h1 style={{ margin: 0, fontSize: 18, fontWeight: 800 }}>
                Não foi possível carregar o Workspace
              </h1>
              <p
                style={{
                  margin: 0,
                  fontSize: 13.5,
                  color: 'var(--muted)',
                  lineHeight: 1.5,
                }}
              >
                {bootstrapError}
              </p>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 10,
                  marginTop: 6,
                }}
              >
                <button
                  type="button"
                  className="pm-btn"
                  onClick={() => setLoginModalOpen(true)}
                >
                  Trocar Conta
                </button>
                <button
                  type="button"
                  className="pm-btn pm-btn-primary"
                  onClick={() => bootstrap()}
                >
                  <RefreshCw size={14} />
                  <span>Tentar Novamente</span>
                </button>
              </div>
            </div>
          </main>
        ) : hasNoDelegatedSpace && !isMainAdmin ? (
          <main
            className="pm-viewport"
            style={{ display: 'grid', placeItems: 'center', padding: 24 }}
          >
            <div
              className="pm-card"
              style={{
                maxWidth: 540,
                width: '100%',
                padding: '32px 34px',
                textAlign: 'center',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: 14,
              }}
            >
              <div
                style={{
                  width: 52,
                  height: 52,
                  borderRadius: 14,
                  background: '#EEF0FA',
                  border: '1px solid #D8DCF2',
                  display: 'grid',
                  placeItems: 'center',
                  color: '#6467C1',
                }}
              >
                <ShieldCheck size={26} />
              </div>

              <h1 style={{ margin: 0, fontSize: 19, fontWeight: 800 }}>
                Conta Google Corporativa Conectada ({currentUser.email})
              </h1>

              <p
                style={{
                  margin: 0,
                  fontSize: 13.5,
                  color: 'var(--muted)',
                  lineHeight: 1.55,
                }}
              >
                Seu acesso ao PermaPlan está ativo, mas nenhum Espaço foi
                delegado ao seu e-mail ainda. Solicite a liberação ao
                Administrador do seu Espaço ou aos Main Admins.
              </p>

              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 10,
                  flexWrap: 'wrap',
                  marginTop: 8,
                }}
              >
                <button
                  type="button"
                  className="pm-btn"
                  onClick={() => setLoginModalOpen(true)}
                >
                  Trocar Conta Google
                </button>
                <button
                  type="button"
                  className="pm-btn pm-btn-primary"
                  onClick={() => bootstrap()}
                >
                  <RefreshCw size={14} />
                  <span>Verificar Novamente</span>
                </button>
              </div>
            </div>
          </main>
        ) : hasNoDelegatedSpace && isMainAdmin ? (
          <main
            className="pm-viewport"
            style={{ display: 'grid', placeItems: 'center', padding: 24 }}
          >
            <div
              className="pm-card"
              style={{
                maxWidth: 500,
                width: '100%',
                padding: '30px 32px',
                textAlign: 'center',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: 14,
              }}
            >
              <h1 style={{ margin: 0, fontSize: 18, fontWeight: 800 }}>
                Bem-vindo, Main Admin ({currentUser.name})
              </h1>
              <p style={{ margin: 0, fontSize: 13.5, color: 'var(--muted)' }}>
                Nenhum espaço ativo no momento. Crie o primeiro espaço isolado
                com os 7 status e 3 prioridades padrão.
              </p>
              <button
                type="button"
                className="pm-btn pm-btn-primary"
                onClick={() => setCreateSpaceModalOpen(true)}
              >
                <FolderPlus size={15} />
                <span>+ Novo Espaço</span>
              </button>
            </div>
          </main>
        ) : (
          <>
            {/* Subbarra compacta de 1 linha com Título do Espaço e métricas */}
            <div className="pm-workspace-bar">
              <div className="pm-space-headline">
                <span
                  className="pm-space-key-badge"
                  style={
                    combinedMode
                      ? {
                          background: '#6467C1',
                          color: '#FFFFFF',
                          borderColor: '#585CAF',
                        }
                      : undefined
                  }
                >
                  {combinedMode ? 'TODOS' : activeSpaceKey}
                </span>
                <h1 className="pm-space-title-inline">
                  {combinedMode
                    ? `Todos os Espaços (${combinedSpacesIncluded.length || spaces.length})${activeCombinedGroup ? ` · ${activeCombinedGroup.name}` : ''} · ${VIEW_TITLES[activeView]}`
                    : activeSpaceObj?.name
                      ? `${activeSpaceObj.name} · ${VIEW_TITLES[activeView]}`
                      : VIEW_TITLES[activeView]}
                </h1>
                {!combinedMode && canCustomizeSpace && (
                  <button
                    type="button"
                    className={`pm-btn pm-btn-icon pm-btn-xs ${
                      activeView === 'space_settings' ? 'pm-btn-indigo' : ''
                    }`}
                    onClick={() => setActiveView('space_settings')}
                    title="Configuração deste Espaço (Workflow, Colunas, Prioridades e Membros)"
                    aria-label="Configuração do Espaço"
                    style={{ flexShrink: 0 }}
                  >
                    <Settings size={13} />
                  </button>
                )}
                <span className="pm-space-meta tabular-nums">
                  {totalCount} tickets · <strong>{formatHours(totalRollupHours)}</strong>
                </span>
                {combinedMode &&
                  combinedConflictsSummary &&
                  combinedConflictsSummary.total_alerts > 0 && (
                    <span
                      style={{
                        fontSize: 10.5,
                        fontWeight: 700,
                        padding: '1px 7px',
                        borderRadius: 999,
                        background: '#FEF3C7',
                        color: '#92400E',
                        border: '1px solid #FDE68A',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      ⚠ {combinedConflictsSummary.total_alerts} alerta(s)
                    </span>
                  )}
              </div>

              <div
                className="pm-mode-switcher"
                role="tablist"
                aria-label="Alternador de Visões PermaPlan e PermaTrack"
              >
                {visibleModeTabs.map((tab) => (
                  <button
                    key={tab.id}
                    role="tab"
                    aria-selected={activeView === tab.id}
                    type="button"
                    className={`pm-mode-tab ${activeView === tab.id ? 'active' : ''}`}
                    onClick={() => setActiveView(tab.id)}
                  >
                    {tab.icon}
                    <span>{tab.label}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* Área Principal da Visão Ativa */}
            <main
              className={`pm-viewport ${
                activeView === 'kanban' ? 'pm-viewport-kanban-column' : ''
              }`}
            >
              {activeView === 'overview' && <OverviewView />}
              {activeView === 'kanban' && <KanbanView />}
              {activeView === 'grid' && <GridView />}
              {activeView === 'project' && <ProjectGanttView />}
              {activeView === 'permatrack' && <PermaTrackView />}
              {activeView === 'space_settings' && <SpaceSettingsView />}
              {activeView === 'admin' && <AdminPanelView />}
            </main>
          </>
        )}
      </div>

      {/* Drawers e Modais Globais */}
      <TicketDrawer />
      <CopilotDrawer />
      <SpacePermissionsModal />
      <CreateSpaceModal />
      <AdminUsersModal />
      <CreateTicketModal />
      <BlockedReasonModal />
      <NoCodeStatusModal />
      <NoCodePrioritiesModal />
      <NoCodeFieldModal />
      <FinOpsModal />
      <LoginModal />
      <MobileBottomNav />
      <PwaInstallBanner />

      {renderToasts()}
    </div>
  );
};

export default App;
