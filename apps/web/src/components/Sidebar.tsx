import React, { useMemo, useState } from 'react';
import {
  BarChart3,
  CalendarRange,
  Clock,
  FolderPlus,
  KanbanSquare,
  Layers,
  Search,
  Settings,
  ShieldCheck,
  Table2,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import type { SpaceRole, ViewMode } from '../types/contract';
import {
  canCustomizeSpaceRole,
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
  const openSpaceSettings = useAppStore((s) => s.openSpaceSettings);
  const combinedMode = useAppStore((s) => s.combinedMode);
  const combinedGroupId = useAppStore((s) => s.combinedGroupId);
  const setCombinedMode = useAppStore((s) => s.setCombinedMode);
  const orgGroups = useAppStore((s) => s.orgGroups);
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
  const canEditSpaceConfig = canCustomizeSpaceRole(effectiveRole);
  const canOpenAdminPanel = isMainAdmin || canManageMembersRole(effectiveRole);
  const [spaceQuery, setSpaceQuery] = useState('');
  const filteredSpaces = useMemo(() => {
    const q = spaceQuery.trim().toLowerCase();
    if (!q) return spaces;
    return spaces.filter(
      (sp) =>
        sp.key.toLowerCase().includes(q) || sp.name.toLowerCase().includes(q)
    );
  }, [spaces, spaceQuery]);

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
            {canEditSpaceConfig && (
              <button
                type="button"
                onClick={() => void openSpaceSettings(singleUserSpace.key)}
                title={`Configurar espaço ${singleUserSpace.key} (Workflow, Colunas, Prioridades e Membros)`}
                aria-label={`Configurar espaço ${singleUserSpace.key}`}
                style={{
                  width: 24,
                  height: 24,
                  borderRadius: 6,
                  border: 0,
                  background:
                    activeView === 'space_settings'
                      ? 'rgba(100, 103, 193, 0.5)'
                      : 'transparent',
                  color: '#FFFFFF',
                  display: 'inline-grid',
                  placeItems: 'center',
                  cursor: 'pointer',
                  flexShrink: 0,
                }}
              >
                <Settings size={13} />
              </button>
            )}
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
              whiteSpace: 'nowrap',
            }}
          >
            <span>Espaços ({spaces.length})</span>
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
                  whiteSpace: 'nowrap',
                  flexShrink: 0,
                }}
                title="Criar Novo Espaço Isolado (Exclusivo Main Admin)"
              >
                <FolderPlus size={11} />
                <span>+ Novo</span>
              </button>
            )}
          </div>

          {spaces.length > 0 && (
            <div
              className="pm-hide-compact"
              style={{ position: 'relative', marginBottom: 6 }}
            >
              <Search
                size={12}
                style={{
                  position: 'absolute',
                  left: 9,
                  top: 9,
                  color: 'rgba(255,255,255,0.55)',
                  pointerEvents: 'none',
                }}
              />
              <input
                type="search"
                aria-label="Pesquisar espaço"
                placeholder="Procurar espaço..."
                value={spaceQuery}
                onChange={(e) => setSpaceQuery(e.target.value)}
                style={{
                  width: '100%',
                  height: 29,
                  borderRadius: 7,
                  border: '1px solid rgba(255, 255, 255, 0.14)',
                  background: 'rgba(255, 255, 255, 0.06)',
                  color: '#FFFFFF',
                  padding: '0 8px 0 26px',
                  fontSize: 11.5,
                  fontFamily: 'inherit',
                  outline: 'none',
                }}
              />
            </div>
          )}

          <div
            className="pm-side-nav"
            role="list"
            aria-label="Lista de espaços autorizados"
            style={{
              maxHeight: filteredSpaces.length > 10 ? 340 : 400,
              overflowY: filteredSpaces.length > 10 ? 'auto' : 'visible',
            }}
          >
            {/* Opção unificada 2-em-1: "Todos os Espaços" dentro do próprio seletor (substitui Visão Consolidada separada) */}
            {spaces.length > 1 && !spaceQuery.trim() && (
              <button
                type="button"
                className={`pm-side-btn ${combinedMode ? 'active' : ''}`}
                style={{ padding: '7px 10px' }}
                onClick={() => {
                  if (activeView === 'space_settings') setActiveView('kanban');
                  void setCombinedMode(true);
                }}
                title="Exibir tickets de todos os seus espaços juntos"
              >
                <Layers size={14} style={{ flexShrink: 0 }} />
                <span
                  className="pm-hide-compact"
                  style={{
                    flex: 1,
                    textAlign: 'left',
                    fontSize: 12.5,
                    fontWeight: 700,
                  }}
                >
                  Todos os Espaços
                </span>
                <span className="pm-side-pill pm-hide-compact">
                  {spaces.length}
                </span>
              </button>
            )}

            {filteredSpaces.map((sp) => {
              const isActive = !combinedMode && sp.key === activeSpaceKey;
              const canConfigThisSpace =
                isMainAdmin ||
                sp.my_role === 'space_admin' ||
                sp.my_role === 'editor' ||
                sp.my_role === 'main_admin';
              return (
                <div
                  key={sp.key}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 2,
                    width: '100%',
                  }}
                >
                  <button
                    type="button"
                    className={`pm-side-btn ${isActive ? 'active' : ''}`}
                    style={{ padding: '7px 8px', flex: 1, minWidth: 0 }}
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
                        textAlign: 'left',
                      }}
                    >
                      {sp.name}
                    </span>
                  </button>
                  {canConfigThisSpace && (
                    <button
                      type="button"
                      className="pm-hide-compact"
                      onClick={(e) => {
                        e.stopPropagation();
                        void openSpaceSettings(sp.key);
                      }}
                      title={`Configurar espaço ${sp.key} (Workflow, Colunas, Prioridades e Membros)`}
                      aria-label={`Configurar espaço ${sp.key}`}
                      style={{
                        width: 24,
                        height: 28,
                        borderRadius: 6,
                        border: 0,
                        background:
                          isActive && activeView === 'space_settings'
                            ? 'rgba(100, 103, 193, 0.4)'
                            : 'transparent',
                        color: 'rgba(255, 255, 255, 0.65)',
                        display: 'inline-grid',
                        placeItems: 'center',
                        cursor: 'pointer',
                        flexShrink: 0,
                      }}
                    >
                      <Settings size={13} />
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          {/* Filtro por Grupo Multidisciplinar exibido apenas quando "Todos os Espaços" está selecionado */}
          {combinedMode && (
            <div
              className="pm-hide-compact"
              style={{
                marginTop: 6,
                padding: '6px 8px',
                borderRadius: 8,
                background: 'rgba(255, 255, 255, 0.06)',
                border: '1px solid rgba(165, 168, 232, 0.24)',
              }}
            >
              <label
                htmlFor="pm-combined-group-select"
                style={{
                  display: 'block',
                  fontSize: 9.5,
                  fontWeight: 700,
                  textTransform: 'uppercase',
                  letterSpacing: 0.5,
                  color: '#C7CAFF',
                  marginBottom: 4,
                }}
              >
                Filtrar por Grupo
              </label>
              <select
                id="pm-combined-group-select"
                aria-label="Filtrar Todos os Espaços por Grupo Multidisciplinar"
                value={combinedGroupId}
                onChange={(e) => setCombinedMode(true, e.target.value)}
                style={{
                  width: '100%',
                  padding: '5px 7px',
                  borderRadius: 6,
                  border: '1px solid rgba(255, 255, 255, 0.18)',
                  background: '#0C1C47',
                  color: '#FFFFFF',
                  fontSize: 11.5,
                  fontWeight: 600,
                  fontFamily: 'inherit',
                  cursor: 'pointer',
                }}
              >
                <option value="">Todos os Grupos</option>
                {orgGroups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name} ({g.member_count})
                  </option>
                ))}
              </select>
            </div>
          )}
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
                  gap: 8,
                  marginBottom: 6,
                  flexWrap: 'nowrap',
                  minWidth: 0,
                }}
              >
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    minWidth: 0,
                  }}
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
                  style={{
                    color: '#C7CAFF',
                    fontWeight: 700,
                    whiteSpace: 'nowrap',
                    flexShrink: 0,
                  }}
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
        </>
      )}
    </aside>
  );
};
