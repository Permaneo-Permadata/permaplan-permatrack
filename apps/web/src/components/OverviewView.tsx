import React, { useEffect, useRef, useState } from 'react';
import {
  draggable,
  dropTargetForElements,
} from '@atlaskit/pragmatic-drag-and-drop/element/adapter';
import { combine } from '@atlaskit/pragmatic-drag-and-drop/combine';
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  Clock,
  GripVertical,
  LayoutGrid,
  PlusCircle,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import type { OverviewWidgetId } from '../types/contract';
import {
  canCustomizeSpaceRole,
  formatHours,
  getAvatarColor,
  getSemanticStatusTheme,
  getSlaBadge,
  resolveEffectiveSpaceRole,
} from '../utils/format';

interface DonutSlice {
  id: string;
  label: string;
  value: number;
  color: string;
  subLabel?: string;
}

const InteractiveDonut: React.FC<{
  title: string;
  subtitle: string;
  totalLabel: string;
  totalValue: number | string;
  slices: DonutSlice[];
  onSliceClick?: (slice: DonutSlice) => void;
}> = ({ title, subtitle, totalLabel, totalValue, slices, onSliceClick }) => {
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const sum = slices.reduce((acc, s) => acc + Math.max(0, s.value), 0);
  const radius = 56;
  const circumference = 2 * Math.PI * radius;
  let cumulativeFraction = 0;

  const hoveredSlice = slices.find((s) => s.id === hoveredId);

  return (
    <div className="pm-card">
      <div className="pm-card-hd">
        <div>
          <div>{title}</div>
          <div style={{ fontSize: 11, color: 'var(--muted)', fontWeight: 500 }}>
            {subtitle}
          </div>
        </div>
      </div>
      <div className="pm-card-bd">
        <div className="pm-donut-layout">
          <svg
            width="148"
            height="148"
            viewBox="0 0 148 148"
            style={{ flexShrink: 0, overflow: 'visible' }}
            role="img"
            aria-label={title}
          >
            <circle
              cx="74"
              cy="74"
              r={radius}
              fill="none"
              stroke="var(--surface-2)"
              strokeWidth="18"
            />
            {sum > 0 &&
              slices.map((sl) => {
                if (sl.value <= 0) return null;
                const frac = sl.value / sum;
                const dash = Math.max(1, frac * circumference - 1.5);
                const offset = -cumulativeFraction * circumference;
                cumulativeFraction += frac;
                const isHovered = hoveredId === sl.id;
                return (
                  <circle
                    key={sl.id}
                    cx="74"
                    cy="74"
                    r={radius}
                    fill="none"
                    stroke={sl.color}
                    strokeWidth={isHovered ? 23 : 18}
                    strokeDasharray={`${dash} ${circumference}`}
                    strokeDashoffset={offset}
                    transform="rotate(-90 74 74)"
                    style={{
                      cursor: onSliceClick ? 'pointer' : 'default',
                      transition: 'stroke-width 0.16s ease, opacity 0.16s ease',
                      opacity: hoveredId && !isHovered ? 0.55 : 1,
                    }}
                    onMouseEnter={() => setHoveredId(sl.id)}
                    onMouseLeave={() => setHoveredId(null)}
                    onClick={() => onSliceClick?.(sl)}
                  />
                );
              })}
            <text
              x="74"
              y="70"
              textAnchor="middle"
              fill="var(--text)"
              fontSize="21"
              fontWeight="800"
              className="tabular-nums"
            >
              {hoveredSlice ? hoveredSlice.value : totalValue}
            </text>
            <text
              x="74"
              y="88"
              textAnchor="middle"
              fill="var(--muted)"
              fontSize="10"
              fontWeight="700"
            >
              {hoveredSlice
                ? hoveredSlice.label.slice(0, 14)
                : totalLabel.toUpperCase()}
            </text>
          </svg>

          <div className="pm-donut-legend">
            {slices.map((sl) => {
              const pct = sum > 0 ? Math.round((sl.value / sum) * 100) : 0;
              return (
                <div
                  key={sl.id}
                  className="pm-legend-row"
                  onMouseEnter={() => setHoveredId(sl.id)}
                  onMouseLeave={() => setHoveredId(null)}
                  onClick={() => onSliceClick?.(sl)}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 7,
                      minWidth: 0,
                    }}
                  >
                    <span
                      className="pm-legend-dot"
                      style={{ background: sl.color }}
                    />
                    <span
                      style={{
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        fontWeight: 600,
                      }}
                    >
                      {sl.label}
                    </span>
                  </div>
                  <span
                    className="tabular-nums"
                    style={{ fontWeight: 800, whiteSpace: 'nowrap' }}
                  >
                    {sl.value}{' '}
                    <span style={{ color: 'var(--muted)', fontWeight: 600 }}>
                      ({pct}%)
                    </span>
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};

const DraggableWidgetWrapper: React.FC<{
  widgetId: OverviewWidgetId;
  title: string;
  editMode: boolean;
  onReorder: (fromId: OverviewWidgetId, toId: OverviewWidgetId) => void;
  children: React.ReactNode;
}> = ({ widgetId, title, editMode, onReorder, children }) => {
  const ref = useRef<HTMLDivElement | null>(null);
  const [isOver, setIsOver] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el || !editMode) return;

    return combine(
      draggable({
        element: el,
        getInitialData: () => ({ type: 'overview-widget', widgetId }),
      }),
      dropTargetForElements({
        element: el,
        canDrop: ({ source }) =>
          source.data.type === 'overview-widget' &&
          source.data.widgetId !== widgetId,
        onDragEnter: () => setIsOver(true),
        onDragLeave: () => setIsOver(false),
        onDrop: ({ source }) => {
          setIsOver(false);
          const from = source.data.widgetId as OverviewWidgetId;
          if (from && from !== widgetId) {
            onReorder(from, widgetId);
          }
        },
      })
    );
  }, [editMode, widgetId, onReorder]);

  return (
    <div
      ref={ref}
      className={`pm-widget-block ${editMode ? 'edit-mode' : ''} ${isOver ? 'drag-over-widget' : ''}`}
    >
      {editMode && (
        <div className="pm-widget-drag-banner">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <GripVertical size={14} /> Arraste para reposicionar: {title}
          </span>
          <span>PUT /overview-layout</span>
        </div>
      )}
      {children}
    </div>
  );
};

export const OverviewView: React.FC = () => {
  const currentUser = useAppStore((s) => s.currentUser);
  const spaces = useAppStore((s) => s.spaces);
  const activeSpaceKey = useAppStore((s) => s.activeSpaceKey);
  const schema = useAppStore((s) => s.schema);
  const overview = useAppStore((s) => s.overview);
  const flatItems = useAppStore((s) => s.flatItems);
  const saveOverviewOrder = useAppStore((s) => s.saveOverviewOrder);
  const setActiveView = useAppStore((s) => s.setActiveView);
  const setKanbanAssigneeFilter = useAppStore((s) => s.setKanbanAssigneeFilter);
  const setGlobalSearch = useAppStore((s) => s.setGlobalSearch);
  const openTicketDrawer = useAppStore((s) => s.openTicketDrawer);

  const effectiveRole = resolveEffectiveSpaceRole(
    currentUser,
    schema,
    spaces,
    activeSpaceKey
  );
  const canCustomizeSpace = canCustomizeSpaceRole(effectiveRole);

  const [editMode, setEditMode] = useState(false);

  const widgetOrder: OverviewWidgetId[] =
    overview.widget_order && overview.widget_order.length > 0
      ? overview.widget_order
      : ['kpis_7d', 'donuts_row', 'sla_health', 'hours_allocation'];

  const handleReorder = (fromId: OverviewWidgetId, toId: OverviewWidgetId) => {
    if (!canCustomizeSpace) return;
    const next = [...widgetOrder];
    const fromIdx = next.indexOf(fromId);
    const toIdx = next.indexOf(toId);
    if (fromIdx === -1 || toIdx === -1) return;
    next.splice(fromIdx, 1);
    next.splice(toIdx, 0, fromId);
    saveOverviewOrder(next);
  };

  // Slices para os 2 Donuts (Por Status na esteira semântica e Por Analista em paleta Permaneo)
  const statusSlices: DonutSlice[] = overview.by_status.map((st) => {
    const theme = getSemanticStatusTheme(st.key, undefined, st.color);
    return {
      id: st.key,
      label: st.label,
      value: st.count,
      color: theme.bar === '#FFFFFF' ? '#CBD5E1' : theme.bar,
    };
  });

  const assigneeSlices: DonutSlice[] = overview.by_assignee.map((asg, idx) => ({
    id: asg.assignee_id || `asg-${idx}`,
    label: `${asg.name} (${formatHours(asg.allocated_hours)})`,
    value: asg.count,
    color: getAvatarColor(asg.initials),
  }));

  const attentionItems = flatItems
    .filter(
      (i) =>
        i.sla_status === 'breached' ||
        i.sla_status === 'at_risk' ||
        i.status === 'BLOCKED'
    )
    .slice(0, 6);

  const maxAreaHours = Math.max(
    1,
    ...overview.hours_by_area.map((a) => a.hours)
  );
  const maxPersonHours = Math.max(
    8,
    ...overview.by_assignee.map((a) => a.allocated_hours)
  );

  const renderWidget = (id: OverviewWidgetId) => {
    switch (id) {
      case 'kpis_7d':
        return (
          <DraggableWidgetWrapper
            key={id}
            widgetId={id}
            title="Resumo Rápido (7 Dias)"
            editMode={editMode}
            onReorder={handleReorder}
          >
            <div className="pm-kpi-grid">
              <div className="pm-card pm-kpi-card">
                <div>
                  <div className="pm-kpi-label">Concluídos (7d)</div>
                  <div className="pm-kpi-value">{overview.kpis_7d.completed_7d}</div>
                  <div className="pm-kpi-sub">Entregas nos últimos 7 dias</div>
                </div>
                <div className="pm-kpi-icon-ring">
                  <CheckCircle2 size={18} color="var(--ana-lime)" />
                </div>
              </div>

              <div className="pm-card pm-kpi-card">
                <div>
                  <div className="pm-kpi-label">Atualizados (7d)</div>
                  <div className="pm-kpi-value">{overview.kpis_7d.updated_7d}</div>
                  <div className="pm-kpi-sub">Movimentações no período</div>
                </div>
                <div className="pm-kpi-icon-ring">
                  <RefreshCw size={18} color="var(--ana-blue)" />
                </div>
              </div>

              <div className="pm-card pm-kpi-card">
                <div>
                  <div className="pm-kpi-label">Criados (7d)</div>
                  <div className="pm-kpi-value">{overview.kpis_7d.created_7d}</div>
                  <div className="pm-kpi-sub">Novos tickets abertos</div>
                </div>
                <div className="pm-kpi-icon-ring">
                  <PlusCircle size={18} color="var(--muted)" />
                </div>
              </div>

              <div className="pm-card pm-kpi-card">
                <div>
                  <div className="pm-kpi-label">Entregas Próx. 7d</div>
                  <div className="pm-kpi-value">{overview.kpis_7d.due_next_7d}</div>
                  <div className="pm-kpi-sub">Vencimentos na semana</div>
                </div>
                <div className="pm-kpi-icon-ring">
                  <CalendarClock size={18} color="var(--brand-bronze)" />
                </div>
              </div>
            </div>
          </DraggableWidgetWrapper>
        );

      case 'donuts_row':
        return (
          <DraggableWidgetWrapper
            key={id}
            widgetId={id}
            title="Por Status & Por Analista"
            editMode={editMode}
            onReorder={handleReorder}
          >
            <div className="pm-donuts-grid">
              <InteractiveDonut
                title="Por Status"
                subtitle="O que está em cada etapa (clique para filtrar)"
                totalLabel="Itens"
                totalValue={overview.total_items}
                slices={statusSlices}
                onSliceClick={(sl) => {
                  setGlobalSearch(sl.id);
                  setActiveView('kanban');
                }}
              />
              <InteractiveDonut
                title="Por Analista"
                subtitle="Carga distribuída por colaborador"
                totalLabel="Alocados"
                totalValue={overview.total_items}
                slices={assigneeSlices}
                onSliceClick={(sl) => {
                  setKanbanAssigneeFilter(sl.id);
                  setActiveView('kanban');
                }}
              />
            </div>
          </DraggableWidgetWrapper>
        );

      case 'sla_health':
        return (
          <DraggableWidgetWrapper
            key={id}
            widgetId={id}
            title="Saúde de SLA & Impedimentos"
            editMode={editMode}
            onReorder={handleReorder}
          >
            <div className="pm-two-col-grid">
              <div className="pm-card">
                <div className="pm-card-hd">
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                    <ShieldCheck size={17} color="var(--ana-lime)" />
                    Saúde de SLA (Expediente Útil 09h–18h BRT · Pausa em BLOCKED)
                  </span>
                  <span
                    className="pm-rollup-badge"
                    style={{ fontSize: 12 }}
                  >
                    {overview.sla_summary.compliance_pct.toFixed(1)}% Compliance
                  </span>
                </div>
                <div className="pm-card-bd">
                  <div className="pm-hbar-track" style={{ height: 12, marginBottom: 16 }}>
                    <div
                      className="pm-hbar-fill"
                      style={{
                        width: `${Math.min(100, overview.sla_summary.compliance_pct)}%`,
                        background: '#6467C1',
                      }}
                    />
                  </div>

                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
                      gap: 10,
                      marginBottom: 14,
                    }}
                  >
                    <div
                      style={{
                        padding: '10px 12px',
                        borderRadius: 8,
                        background: 'var(--surface-2)',
                        border: '1px solid var(--border-subtle)',
                      }}
                    >
                      <div style={{ fontSize: 11, color: 'var(--muted)', fontWeight: 700 }}>
                        NO PRAZO
                      </div>
                      <div
                        className="tabular-nums"
                        style={{ fontSize: 22, fontWeight: 800, color: 'var(--ana-lime)' }}
                      >
                        {overview.sla_summary.on_track_count}
                      </div>
                    </div>

                    <div
                      style={{
                        padding: '10px 12px',
                        borderRadius: 8,
                        background: 'var(--surface-2)',
                        border: '1px solid var(--border-subtle)',
                      }}
                    >
                      <div style={{ fontSize: 11, color: 'var(--muted)', fontWeight: 700 }}>
                        EM RISCO
                      </div>
                      <div
                        className="tabular-nums"
                        style={{ fontSize: 22, fontWeight: 800, color: 'var(--brand-bronze)' }}
                      >
                        {overview.sla_summary.at_risk_count}
                      </div>
                    </div>

                    <div
                      style={{
                        padding: '10px 12px',
                        borderRadius: 8,
                        background: 'var(--surface-2)',
                        border: '1px solid var(--border-subtle)',
                      }}
                    >
                      <div style={{ fontSize: 11, color: 'var(--muted)', fontWeight: 700 }}>
                        ESTOURADOS
                      </div>
                      <div
                        className="tabular-nums"
                        style={{ fontSize: 22, fontWeight: 800, color: 'var(--ana-red)' }}
                      >
                        {overview.sla_summary.breached_count}
                      </div>
                    </div>
                  </div>

                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      flexWrap: 'wrap',
                      gap: 8,
                      fontSize: 12.5,
                      color: 'var(--muted)',
                      paddingTop: 10,
                      borderTop: '1px solid var(--border-subtle)',
                    }}
                    className="tabular-nums"
                  >
                    <span>
                      Tempo útil ativo médio:{' '}
                      <strong style={{ color: 'var(--text)' }}>
                        {formatHours(overview.sla_summary.avg_active_hours)}
                      </strong>
                    </span>
                    <span>
                      Tempo médio pausado (BLOCKED):{' '}
                      <strong style={{ color: 'var(--brand-bronze)' }}>
                        {formatHours(overview.sla_summary.avg_blocked_hours)}
                      </strong>
                    </span>
                  </div>
                </div>
              </div>

              <div className="pm-card">
                <div className="pm-card-hd">
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                    <AlertTriangle size={16} color="var(--ana-orange)" />
                    Radar de Atenção (Bloqueados / Risco / Estouro)
                  </span>
                </div>
                <div
                  className="pm-card-bd"
                  style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
                >
                  {attentionItems.length === 0 ? (
                    <div style={{ color: 'var(--muted)', fontSize: 13 }}>
                      Nenhum item bloqueado ou em risco de SLA neste espaço.
                    </div>
                  ) : (
                    attentionItems.map((it) => {
                      const slaMeta = getSlaBadge(it.sla_status);
                      return (
                        <button
                          key={it.id}
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            openTicketDrawer(it.id);
                          }}
                          style={{
                            width: '100%',
                            textAlign: 'left',
                            fontFamily: 'inherit',
                            color: 'inherit',
                            flexShrink: 0,
                            minHeight: 44,
                            padding: '9px 12px',
                            borderRadius: 9,
                            background: 'var(--surface-2)',
                            border: '1px solid var(--border-subtle)',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 10,
                            cursor: 'pointer',
                          }}
                        >
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div style={{ fontSize: 12.5, fontWeight: 700, overflowWrap: 'anywhere' }}>
                              <span style={{ color: 'var(--accent-link)', marginRight: 6 }}>
                                {it.code}
                              </span>
                              {it.title}
                            </div>
                            {it.blocked_reason && (
                              <div
                                style={{
                                  fontSize: 11,
                                  color: '#B91C1C',
                                  marginTop: 2,
                                }}
                              >
                                ⏸ {it.blocked_reason}
                              </div>
                            )}
                          </div>
                          <span
                            style={{
                              flexShrink: 0,
                              fontSize: 10.5,
                              fontWeight: 700,
                              padding: '2px 8px',
                              borderRadius: 999,
                              background: slaMeta.bg,
                              color: slaMeta.color,
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {it.status === 'BLOCKED' ? 'BLOCKED' : slaMeta.label}
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            </div>
          </DraggableWidgetWrapper>
        );

      case 'hours_allocation':
      default:
        return (
          <DraggableWidgetWrapper
            key={id}
            widgetId={id}
            title="Alocação de Horas por Área e Colaborador"
            editMode={editMode}
            onReorder={handleReorder}
          >
            <div className="pm-two-col-grid">
              <div className="pm-card">
                <div className="pm-card-hd">
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                    <Clock size={16} color="var(--brand-bronze)" />
                    Alocação de Horas por Área
                  </span>
                  <button
                    type="button"
                    className="pm-btn pm-btn-sm"
                    onClick={() => setActiveView('permatrack')}
                  >
                    Abrir PermaTrack →
                  </button>
                </div>
                <div
                  className="pm-card-bd"
                  style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
                >
                  {overview.hours_by_area.map((ar) => {
                    const pct = Math.min(100, (ar.hours / maxAreaHours) * 100);
                    return (
                      <div key={ar.area}>
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            fontSize: 12.5,
                            fontWeight: 700,
                            marginBottom: 4,
                          }}
                        >
                          <span>{ar.area}</span>
                          <span className="tabular-nums">{formatHours(ar.hours)}</span>
                        </div>
                        <div className="pm-hbar-track">
                          <div
                            className="pm-hbar-fill"
                            style={{ width: `${pct}%`, background: 'var(--ana-blue)' }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="pm-card">
                <div className="pm-card-hd">
                  <span>Carga de Horas Alocadas por Pessoa</span>
                  <span style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                    Roll-up Folhas + PermaTrack
                  </span>
                </div>
                <div
                  className="pm-card-bd"
                  style={{ display: 'flex', flexDirection: 'column', gap: 11 }}
                >
                  {overview.by_assignee.map((asg) => {
                    const pct = Math.min(
                      100,
                      (asg.allocated_hours / maxPersonHours) * 100
                    );
                    const avColor = getAvatarColor(asg.initials);
                    return (
                      <div key={asg.assignee_id || asg.name}>
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            fontSize: 12.5,
                            marginBottom: 4,
                          }}
                        >
                          <span
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 7,
                              fontWeight: 700,
                            }}
                          >
                            <span
                              className="pm-avatar"
                              style={{
                                width: 22,
                                height: 22,
                                fontSize: 9.5,
                                background: avColor,
                              }}
                            >
                              {asg.initials}
                            </span>
                            {asg.name}
                          </span>
                          <span className="tabular-nums" style={{ fontWeight: 800 }}>
                            {formatHours(asg.allocated_hours)}{' '}
                            <span style={{ color: 'var(--muted)', fontWeight: 500 }}>
                              ({asg.count} itens)
                            </span>
                          </span>
                        </div>
                        <div className="pm-hbar-track">
                          <div
                            className="pm-hbar-fill"
                            style={{ width: `${pct}%`, background: 'var(--brand-sage)' }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </DraggableWidgetWrapper>
        );
    }
  };

  return (
    <div className="pm-overview-wrap">
      <div className="pm-overview-toolbar">
        <div>
          <h2 style={{ margin: 0, fontSize: 18, fontWeight: 800 }}>
            Resumo Executivo · SLA &amp; Alocação de Horas
          </h2>
          <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>
            Métricas consolidadas em tempo real com rastreabilidade N0 sobre o Ledger de atividades
          </div>
        </div>

        {canCustomizeSpace && (
          <button
            type="button"
            className={`pm-btn ${editMode ? 'pm-btn-primary' : ''}`}
            onClick={() => setEditMode(!editMode)}
          >
            <LayoutGrid size={15} />
            <span>
              {editMode
                ? '✓ Concluir Edição de Layout'
                : 'Editar Layout (Clica e Arrasta)'}
            </span>
          </button>
        )}
      </div>

      {widgetOrder.map((wId) => renderWidget(wId))}
    </div>
  );
};
