import React from 'react';
import {
  ArrowLeft,
  BarChart3,
  CalendarRange,
  Clock,
  FolderPlus,
  KanbanSquare,
  ShieldCheck,
  Table2,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import type { SpaceRole, ViewMode } from '../types/contract';
import {
  canManageMembersRole,
  formatHours,
  getSpaceRoleBadge,
  resolveEffectiveSpaceRole,
} from '../utils/format';

const NAV_VIEWS: { mode: ViewMode; label: string; icon: React.ReactNode }[] = [
  { mode: 'overview', label: 'Resumo & SLA', icon: <BarChart3 size={16} /> },
  { mode: 'kanban', label: 'Quadro Kanban', icon: <KanbanSquare size={16} /> },
  { mode: 'grid', label: 'Grid Hierárquico', icon: <Table2 size={16} /> },
  { mode: 'project', label: 'Project (Gantt)', icon: <CalendarRange size={16} /> },
  { mode: 'permatrack', label: 'PermaTrack', icon: <Clock size={16} /> },
];

export const Sidebar: React.FC = () => {
  const currentUser = useAppStore((s) => s.currentUser);
  const spaces = useAppStore((s) => s.spaces);
  const activeSpaceKey = useAppStore((s) => s.activeSpaceKey);
  const schema = useAppStore((s) => s.schema);
  const switchSpace = useAppStore((s) => s.switchSpace);
  const setCreateSpaceModalOpen = useAppStore(
    (s) => s.setCreateSpaceModalOpen
  );

  const activeView = useAppStore((s) => s.activeView);
  const setActiveView = useAppStore((s) => s.setActiveView);
  const totalCount = useAppStore((s) => s.totalCount);
  const totalRollupHours = useAppStore((s) => s.totalRollupHours);
  const overview = useAppStore((s) => s.overview);
  const sseConnected = useAppStore((s) => s.sseConnected);
  const isOfflineFallback = useAppStore((s) => s.isOfflineFallback);

  const emailLower = (currentUser.email || '').toLowerCase();
  const isMainAdmin =
    Boolean(currentUser.is_main_admin) ||
    emailLower === 'vinicius.pinheiro@grupopermaneo.com.br' ||
    emailLower === 'guilherme.pandur@grupopermaneo.com.br';

  const showMultiSpaceSection = isMainAdmin || spaces.length > 1;
  const singleUserSpace =
    !isMainAdmin && spaces.length === 1 ? spaces[0] : null;
  const effectiveRole = resolveEffectiveSpaceRole(
    currentUser,
    schema,
    spaces,
    activeSpaceKey
  );
  const canOpenAdminPanel = isMainAdmin || canManageMembersRole(effectiveRole);

  const getRoleShort = (role?: SpaceRole): string => {
    const eff: SpaceRole = isMainAdmin ? 'main_admin' : role || 'user';
    return getSpaceRoleBadge(eff).shortLabel;
  };

  return (
    <aside
      className="pm-sidebar"
      aria-label="Navegação Institucional Grupo Permaneo"
    >
      <div className="pm-brand-header">
        <img
          src={`${import.meta.env.BASE_URL}brand/logo.svg`}
          alt="Grupo Permaneo"
          className="pm-brand-logo pm-hide-compact"
        />
        <div className="pm-brand-sub pm-hide-compact">
          <span>PERMAPLAN · PERMATRACK</span>
        </div>

        {/* Usuário comum com apenas 1 espaço: cabeçalho discreto sem lista poluída */}
        {singleUserSpace && (
          <div
            className="pm-hide-compact"
            style={{
              marginTop: 12,
              padding: '7px 10px',
              borderRadius: 9,
              background: 'rgba(255, 255, 255, 0.07)',
              border: '1px solid rgba(255, 255, 255, 0.12)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 7,
                minWidth: 0,
              }}
            >
              <span className="pm-space-key-badge">{singleUserSpace.key}</span>
              <span
                title={singleUserSpace.name}
                style={{
                  fontSize: 12,
                  fontWeight: 600,
                  color: '#FFFFFF',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {singleUserSpace.name}
              </span>
            </div>
            <span
              style={{
                fontSize: 9.5,
                fontWeight: 700,
                padding: '2px 6px',
                borderRadius: 999,
                background: 'rgba(100, 103, 193, 0.35)',
                color: '#E0E2FF',
                flexShrink: 0,
              }}
            >
              {getRoleShort(singleUserSpace.my_role)}
            </span>
          </div>
        )}
      </div>

      {/* Seção Meus Espaços (Main Admin OU colaborador com > 1 espaço delegado) */}
      {showMultiSpaceSection && (
        <div style={{ marginBottom: 10 }}>
          <div
            className="pm-side-label pm-hide-compact"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 6,
            }}
          >
            <span>Meus Espaços ({spaces.length})</span>
            {isMainAdmin && (
              <button
                type="button"
                onClick={() => setCreateSpaceModalOpen(true)}
                style={{
                  border: '1px solid rgba(165, 168, 232, 0.35)',
                  background: 'rgba(100, 103, 193, 0.24)',
                  color: '#FFFFFF',
                  borderRadius: 6,
                  padding: '2px 7px',
                  fontSize: 10,
                  fontWeight: 700,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  fontFamily: 'inherit',
                }}
                title="Criar Novo Espaço Isolado (Exclusivo Main Admin)"
              >
                <FolderPlus size={11} />
                <span>+ Novo Espaço</span>
              </button>
            )}
          </div>

          <div
            className="pm-side-nav"
            role="list"
            aria-label="Lista de espaços autorizados"
            style={{ maxHeight: 196, overflowY: 'auto' }}
          >
            {spaces.map((sp) => {
              const isActive = sp.key === activeSpaceKey;
              return (
                <button
                  key={sp.key}
                  type="button"
                  className={`pm-side-btn ${isActive ? 'active' : ''}`}
                  style={{ padding: '7px 10px' }}
                  onClick={() => switchSpace(sp.key)}
                  title={`${sp.key} — ${sp.name} (${getRoleShort(sp.my_role)})`}
                >
                  <span className="pm-space-key-badge">{sp.key}</span>
                  <span
                    className="pm-hide-compact"
                    style={{
                      flex: 1,
                      minWidth: 0,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      fontSize: 12.5,
                    }}
                  >
                    {sp.name}
                  </span>
                  <span
                    className="pm-hide-compact"
                    style={{
                      fontSize: 9.5,
                      fontWeight: 700,
                      padding: '1px 6px',
                      borderRadius: 999,
                      background: isActive
                        ? 'rgba(255, 255, 255, 0.22)'
                        : 'rgba(255, 255, 255, 0.08)',
                      color: '#FFFFFF',
                      flexShrink: 0,
                    }}
                  >
                    {getRoleShort(sp.my_role)}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {spaces.length > 0 && (
        <>
          <div className="pm-side-label pm-hide-compact">Menu Principal</div>
          <nav className="pm-side-nav" aria-label="Visões">
            {NAV_VIEWS.map((v) => (
              <button
                key={v.mode}
                type="button"
                className={`pm-side-btn ${activeView === v.mode ? 'active' : ''}`}
                onClick={() => setActiveView(v.mode)}
                title={v.label}
              >
                {v.icon}
                <span className="pm-hide-compact">{v.label}</span>
                {v.mode === 'grid' && (
                  <span className="pm-side-pill pm-hide-compact">
                    {totalCount}
                  </span>
                )}
              </button>
            ))}
            {canOpenAdminPanel && (
              <button
                type="button"
                className={`pm-side-btn ${activeView === 'admin' ? 'active' : ''}`}
                onClick={() => setActiveView('admin')}
                title="Painel Admin · Gerenciar Usuários, Espaços e Permissões"
              >
                <ShieldCheck size={16} />
                <span className="pm-hide-compact">Painel Admin</span>
              </button>
            )}
          </nav>

          <div className="pm-sidebar-footer pm-hide-compact">
            <div className="pm-telemetry-card">
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginBottom: 6,
                }}
              >
                <span
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
                >
                  <span
                    className={`pm-pulse-dot ${sseConnected && !isOfflineFallback ? '' : 'offline'}`}
                  />
                  <strong>
                    {isOfflineFallback
                      ? 'Preview Local'
                      : sseConnected
                        ? 'Sincronizado'
                        : 'Conectando...'}
                  </strong>
                </span>
                <span
                  style={{ color: '#C7CAFF', fontWeight: 700 }}
                  className="tabular-nums"
                >
                  {overview.sla_summary.compliance_pct.toFixed(0)}% SLA
                </span>
              </div>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  fontSize: 11,
                  color: '#9bb0d1',
                }}
                className="tabular-nums"
              >
                <span>Horas Alocadas:</span>
                <strong style={{ color: '#f6f7f0' }}>
                  {formatHours(totalRollupHours)}
                </strong>
              </div>
            </div>
          </div>

          <div style={{ marginTop: 10 }}>
            <a
              href={`${(import.meta.env.VITE_PORTAL_URL || 'https://permahub.com.br').replace(/\/+$/, '')}/dashboard`}
              className="pm-side-btn"
              title="Voltar ao Portal PermaHub"
              style={{
                width: '100%',
                background: 'rgba(255, 255, 255, 0.06)',
                border: '1px solid rgba(255, 255, 255, 0.12)',
                color: '#E2E8F0',
                textDecoration: 'none',
                fontWeight: 600,
              }}
            >
              <ArrowLeft size={15} />
              <span className="pm-hide-compact">Voltar ao Portal</span>
            </a>
          </div>
        </>
      )}
    </aside>
  );
};
