import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  draggable,
  dropTargetForElements,
} from '@atlaskit/pragmatic-drag-and-drop/element/adapter';
import { combine } from '@atlaskit/pragmatic-drag-and-drop/combine';
import {
  AlertTriangle,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Layers,
  PauseCircle,
  Plus,
  Search,
  Settings2,
  X,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { UserAvatar } from './UserAvatar';
import type {
  ItemType,
  KanbanGroupBy,
  Priority,
  StatusDef,
  WorkItem,
} from '../types/contract';
import {
  canCustomizeSpaceRole,
  formatHours,
  getPredictiveSlaRisk,
  getPriorityMeta,
  getSemanticStatusTheme,
  getTodayBrtYmd,
  getTypeBadge,
  resolveEffectiveSpaceRole,
} from '../utils/format';

const KanbanCardItem: React.FC<{
  item: WorkItem;
  parentItem?: WorkItem;
}> = ({ item, parentItem }) => {
  const openTicketDrawer = useAppStore((s) => s.openTicketDrawer);
  const requestStatusTransition = useAppStore((s) => s.requestStatusTransition);
  const updateWorkItem = useAppStore((s) => s.updateWorkItem);
  const usersDirectory = useAppStore((s) => s.usersDirectory);
  const priorities = useAppStore((s) => s.schema.priorities);
  const statuses = useAppStore((s) => s.schema.statuses);
  const flatItems = useAppStore((s) => s.flatItems);
  const combinedMode = useAppStore((s) => s.combinedMode);

  const cardRef = useRef<HTMLDivElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [epicExpanded, setEpicExpanded] = useState(false);

  useEffect(() => {
    const el = cardRef.current;
    if (!el) return;
    return combine(
      draggable({
        element: el,
        getInitialData: () => ({
          type: 'kanban-card',
          itemId: item.id,
          fromStatus: item.status,
          lexorank: item.lexorank,
        }),
        onDragStart: () => setDragging(true),
        onDrop: () => setDragging(false),
      }),
      dropTargetForElements({
        element: el,
        canDrop: ({ source }) =>
          source.data.type === 'kanban-card' && source.data.itemId !== item.id,
        onDrop: ({ source }) => {
          const draggedId = source.data.itemId as string;
          const dragged = flatItems.find((x) => x.id === draggedId);
          if (!dragged) return;
          const newRank = Math.max(1, item.lexorank - 15);
          requestStatusTransition(dragged, item.status, { lexorank: newRank });
        },
      })
    );
  }, [item.id, item.status, item.lexorank, flatItems, requestStatusTransition]);

  const typeMeta = getTypeBadge(item.item_type);
  const isDone = item.status === 'DONE';
  const todayYmd = getTodayBrtYmd();
  const isOverdue = !isDone && item.due_date && item.due_date < todayYmd;
  const slaRisk = getPredictiveSlaRisk(item, statuses);

  const parentLabel =
    parentItem?.title || item.parent_title || item.parent_code || '';
  const firstName = (item.assignee_name || 'Sem resp.').split(' ')[0];

  const hasCurrentPrioInSchema = priorities.some(
    (p) => p.key.toLowerCase() === String(item.priority || '').toLowerCase()
  );
  const currentPrioMeta = getPriorityMeta(item.priority, priorities);

  return (
    <div
      ref={cardRef}
      className={`pm-kcard ${dragging ? 'dragging' : ''}`}
      data-ticket-code={item.code}
      onClick={() => openTicketDrawer(item.id)}
    >
      {/* ZONA 1: Código em linha única à esquerda + Pílula contida do Responsável à direita */}
      <div className="pm-kcard-top">
        <div className="pm-kcard-code">
          {combinedMode && item.space_key && (
            <span
              title={item.space_name || `Espaço ${item.space_key}`}
              style={{
                fontSize: 9.5,
                fontWeight: 800,
                padding: '1px 5px',
                borderRadius: 4,
                background: '#EEF0FA',
                color: '#3A4183',
                border: '1px solid #D8DCF2',
                lineHeight: 1.3,
                flexShrink: 0,
              }}
            >
              [{item.space_key}]
            </span>
          )}
          <span
            title={typeMeta.label}
            style={{ color: typeMeta.color, fontSize: 12, lineHeight: 1 }}
          >
            {typeMeta.icon}
          </span>
          <span
            style={{
              textDecoration: isDone ? 'line-through' : 'none',
            }}
          >
            {item.code}
          </span>
        </div>

        <div
          className="pm-kcard-assignee-wrap"
          onClick={(e) => e.stopPropagation()}
          style={{
            background: 'var(--bg-deep)',
            border: '1px solid var(--border-subtle)',
            padding: '2px 8px 2px 3px',
            gap: 5,
            maxWidth: 138,
            minWidth: 0,
          }}
        >
          <UserAvatar
            name={item.assignee_name}
            initials={item.assignee_initials}
            avatarUrl={
              useAppStore
                .getState()
                .usersDirectory.find((u) => u.id === item.assignee_id)
                ?.avatar_url
            }
            size={20}
            fontSize={8.5}
            style={{
              border: 'none',
              boxShadow: 'none',
              pointerEvents: 'none',
            }}
          />
          <span
            style={{
              fontSize: 11,
              fontWeight: 600,
              color: 'var(--text)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              pointerEvents: 'none',
            }}
          >
            {firstName}
          </span>
          <select
            aria-label={`Alterar responsável de ${item.code}`}
            title={`Responsável: ${item.assignee_name} (clique para alterar)`}
            value={item.assignee_id}
            onChange={(e) =>
              updateWorkItem(item.id, { assignee_id: e.target.value })
            }
            style={{
              position: 'absolute',
              inset: 0,
              opacity: 0,
              cursor: 'pointer',
              width: '100%',
              height: '100%',
            }}
          >
            {usersDirectory.map((u) => (
              <option key={u.id} value={u.id}>
                {u.initials} · {u.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* ZONA 2: Título + Contexto de Bloqueio ou Épico */}
      <div className="pm-kcard-title">{item.title}</div>

      {item.status === 'BLOCKED' && item.blocked_reason && (
        <div className="pm-kcard-blocked-note">
          <PauseCircle
            size={11}
            style={{ verticalAlign: 'middle', marginRight: 4 }}
          />
          {item.blocked_reason}
        </div>
      )}

      {/* F4: Alertas Determinísticos N0 de Conflito & Sobrecarga */}
      {item.conflicts && item.conflicts.length > 0 && (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
            marginTop: 6,
          }}
        >
          {item.conflicts.map((cf, idx) => {
            const isCrit = cf.severity === 'critical';
            return (
              <div
                key={`${cf.kind}-${idx}`}
                title={cf.message}
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 5,
                  padding: '4px 7px',
                  borderRadius: 6,
                  background: isCrit ? '#FEE2E2' : '#FEF3C7',
                  color: isCrit ? '#991B1B' : '#92400E',
                  border: `1px solid ${isCrit ? '#FECACA' : '#FDE68A'}`,
                  fontSize: 10.5,
                  fontWeight: 700,
                  lineHeight: 1.35,
                }}
              >
                <AlertTriangle
                  size={11}
                  style={{ flexShrink: 0, marginTop: 1 }}
                />
                <span>{cf.message}</span>
              </div>
            );
          })}
        </div>
      )}

      {(item.parent_id || parentLabel) && (
        <div className="pm-epic-pill-box">
          <button
            type="button"
            className="pm-epic-pill-btn"
            onClick={(e) => {
              e.stopPropagation();
              setEpicExpanded((v) => !v);
            }}
            title="Clique para expandir detalhes do Épico / Ticket Pai"
          >
            {epicExpanded ? (
              <ChevronDown size={12} style={{ flexShrink: 0 }} />
            ) : (
              <ChevronRight size={12} style={{ flexShrink: 0 }} />
            )}
            <span
              style={{
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                minWidth: 0,
              }}
            >
              {item.parent_code ? `${item.parent_code} · ` : ''}
              {parentLabel}
            </span>
          </button>

          {epicExpanded && (
            <div
              className="pm-epic-expanded-card"
              onClick={(e) => e.stopPropagation()}
            >
              <div style={{ fontWeight: 700, marginBottom: 5 }}>
                {parentItem?.code || item.parent_code} — {parentLabel}
              </div>
              {parentItem && (
                <>
                  <div
                    className="pm-tricolor-bar"
                    style={{ marginBottom: 6 }}
                    title={`Concluído ${parentItem.progress_breakdown.done_pct}% · Em andamento ${parentItem.progress_breakdown.active_pct}%`}
                  >
                    <div
                      style={{
                        width: `${parentItem.progress_breakdown.done_pct}%`,
                        background: '#22A06B',
                      }}
                    />
                    <div
                      style={{
                        width: `${parentItem.progress_breakdown.active_pct}%`,
                        background: '#EAB308',
                      }}
                    />
                  </div>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      color: 'var(--muted)',
                    }}
                  >
                    <span>
                      Roll-up:{' '}
                      <strong>{formatHours(parentItem.allocated_hours)}</strong>
                    </span>
                    <button
                      type="button"
                      className="pm-cite-pill"
                      onClick={() => openTicketDrawer(parentItem.id)}
                    >
                      Abrir Pai →
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      )}

      {/* ZONA 3: Rodapé limpo e contido (Data de Entrega + Risco SLA + Prioridade Dinâmica) */}
      <div
        className="pm-kcard-inline-bar"
        onClick={(e) => e.stopPropagation()}
      >
        <input
          type="date"
          className={`pm-kcard-inline-date tabular-nums ${isOverdue ? 'overdue' : ''}`}
          value={(item.due_date || '').slice(0, 10)}
          title="Alterar data de entrega direto no card"
          aria-label={`Data de entrega de ${item.code}`}
          onChange={(e) => {
            if (e.target.value) {
              updateWorkItem(item.id, { due_date: e.target.value });
            }
          }}
        />

        {slaRisk && (
          <span
            title={slaRisk.reason}
            style={{
              fontSize: 9.5,
              fontWeight: 700,
              padding: '2px 6px',
              borderRadius: 999,
              background: slaRisk.bg,
              color: slaRisk.fg,
              border: `1px solid ${slaRisk.border}`,
              whiteSpace: 'nowrap',
              flexShrink: 0,
            }}
          >
            {slaRisk.label}
          </span>
        )}

        <select
          className="pm-kcard-inline-select"
          style={{
            background: currentPrioMeta.bg,
            color: currentPrioMeta.color,
          }}
          value={item.priority}
          title="Alterar prioridade direto no card"
          aria-label={`Prioridade de ${item.code}`}
          onChange={(e) =>
            updateWorkItem(item.id, { priority: e.target.value as Priority })
          }
        >
          {!hasCurrentPrioInSchema && item.priority && (
            <option value={item.priority}>
              {currentPrioMeta.symbol} {currentPrioMeta.label}
            </option>
          )}
          {priorities.map((p) => {
            const meta = getPriorityMeta(p.key, priorities);
            return (
              <option key={p.key} value={p.key}>
                {meta.symbol} {p.label}
              </option>
            );
          })}
        </select>
      </div>
    </div>
  );
};

const KanbanColumn: React.FC<{
  statusDef: StatusDef;
  items: WorkItem[];
  parentLookup: Map<string, WorkItem>;
  groupPreset?: Partial<WorkItem>;
  canCustomizeSpace: boolean;
  onReorderColumn: (fromId: string, toId: string) => void;
}> = ({
  statusDef,
  items,
  parentLookup,
  groupPreset,
  canCustomizeSpace,
  onReorderColumn,
}) => {
  const flatItems = useAppStore((s) => s.flatItems);
  const requestStatusTransition = useAppStore((s) => s.requestStatusTransition);
  const createWorkItem = useAppStore((s) => s.createWorkItem);
  const setNewStatusModalOpen = useAppStore((s) => s.setNewStatusModalOpen);
  const deleteStatus = useAppStore((s) => s.deleteStatus);
  const activeSpaceKey = useAppStore((s) => s.activeSpaceKey);
  const statusesCount = useAppStore((s) => s.schema.statuses.length);

  const colRef = useRef<HTMLDivElement | null>(null);
  const hdRef = useRef<HTMLDivElement | null>(null);
  const [isCardOver, setIsCardOver] = useState(false);

  const [quickOpen, setQuickOpen] = useState(false);
  const [quickTitle, setQuickTitle] = useState('');
  const [quickType, setQuickType] = useState<ItemType>('Task');

  useEffect(() => {
    const colEl = colRef.current;
    const hdEl = hdRef.current;
    if (!colEl || !hdEl) return;

    const cleanups = [
      dropTargetForElements({
        element: colEl,
        canDrop: ({ source }) =>
          source.data.type === 'kanban-card' ||
          (canCustomizeSpace &&
            source.data.type === 'kanban-column' &&
            source.data.statusId !== statusDef.id),
        onDragEnter: () => setIsCardOver(true),
        onDragLeave: () => setIsCardOver(false),
        onDrop: ({ source, location }) => {
          setIsCardOver(false);
          if (source.data.type === 'kanban-column' && canCustomizeSpace) {
            onReorderColumn(source.data.statusId as string, statusDef.id);
            return;
          }
          if (location.current.dropTargets.length > 1) return;
          const itemId = source.data.itemId as string;
          const dragged = flatItems.find((x) => x.id === itemId);
          if (dragged) {
            requestStatusTransition(dragged, statusDef.key, groupPreset);
          }
        },
      }),
    ];

    if (canCustomizeSpace) {
      cleanups.push(
        draggable({
          element: hdEl,
          getInitialData: () => ({
            type: 'kanban-column',
            statusId: statusDef.id,
          }),
        })
      );
    }

    return combine(...cleanups);
  }, [
    statusDef.id,
    statusDef.key,
    flatItems,
    canCustomizeSpace,
    requestStatusTransition,
    onReorderColumn,
    groupPreset,
  ]);

  const handleQuickCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickTitle.trim()) return;
    const today = getTodayBrtYmd();
    const ok = await createWorkItem({
      title: quickTitle.trim(),
      item_type: quickType,
      status: statusDef.key,
      start_date: today,
      ...(groupPreset || {}),
    });
    if (ok) {
      setQuickTitle('');
      setQuickOpen(false);
    }
  };

  const wipExceeded =
    statusDef.wip_limit > 0 && items.length > statusDef.wip_limit;
  const stTheme = getSemanticStatusTheme(
    statusDef.key,
    statusDef.sla_behavior,
    statusDef.color
  );
  const isWhiteCol = stTheme.bar === '#FFFFFF';

  return (
    <div
      ref={colRef}
      className={`pm-kanban-col ${isCardOver ? 'drag-over-col' : ''}`}
    >
      <div
        ref={hdRef}
        className="pm-kanban-col-hd"
        style={{ cursor: canCustomizeSpace ? 'grab' : 'default' }}
        title={canCustomizeSpace ? 'Arraste para reordenar coluna' : undefined}
      >
        <div className="pm-col-title-group">
          <span
            className="pm-col-dot"
            style={{
              background: isWhiteCol ? '#FFFFFF' : stTheme.dot,
              border: isWhiteCol ? '1.5px solid #94A3B8' : undefined,
            }}
          />
          <span className="pm-col-label">{statusDef.label}</span>
          <span
            className={`pm-col-count tabular-nums ${wipExceeded ? 'wip-exceeded' : ''}`}
          >
            {items.length}
            {statusDef.wip_limit > 0 ? `/${statusDef.wip_limit}` : ''}
          </span>
        </div>

        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            flexShrink: 0,
          }}
        >
          {statusDef.sla_behavior === 'paused' && (
            <span
              title="Pausa relógio de SLA"
              style={{
                fontSize: 9.5,
                padding: '1px 6px',
                borderRadius: 999,
                background: '#FEE2E2',
                color: '#B91C1C',
                fontWeight: 700,
              }}
            >
              SLA Pausado
            </span>
          )}
          {canCustomizeSpace && (
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
              <button
                type="button"
                className="pm-btn pm-btn-icon"
                style={{
                  width: 24,
                  height: 24,
                  border: 'none',
                  background: 'transparent',
                }}
                onClick={() => setNewStatusModalOpen(true, statusDef)}
                title="Editar etapa/coluna"
                aria-label={`Editar coluna ${statusDef.label}`}
              >
                <Settings2 size={13} />
              </button>
              <button
                type="button"
                className="pm-btn pm-btn-icon"
                disabled={statusesCount <= 1}
                style={{
                  width: 24,
                  height: 24,
                  border: 'none',
                  background: 'transparent',
                  color: statusesCount <= 1 ? 'var(--muted)' : '#DC4C4C',
                }}
                onClick={() => {
                  if (
                    window.confirm(
                      `Excluir a coluna "${statusDef.label}"? Os tickets nela serão movidos para a primeira etapa disponível.`
                    )
                  ) {
                    void deleteStatus(activeSpaceKey, statusDef.id);
                  }
                }}
                title="Excluir coluna"
                aria-label={`Excluir coluna ${statusDef.label}`}
              >
                <X size={13} />
              </button>
            </div>
          )}
        </div>
      </div>

      <div className="pm-kanban-cards">
        {items.map((it) => (
          <KanbanCardItem
            key={it.id}
            item={it}
            parentItem={
              it.parent_id ? parentLookup.get(it.parent_id) : undefined
            }
          />
        ))}
      </div>

      <div className="pm-quick-add-footer">
        {!quickOpen ? (
          <button
            type="button"
            className="pm-quick-add-trigger"
            onClick={() => setQuickOpen(true)}
          >
            <Plus size={14} />
            <span>Criar rápido</span>
          </button>
        ) : (
          <form
            onSubmit={handleQuickCreate}
            style={{ display: 'flex', flexDirection: 'column', gap: 6 }}
          >
            <input
              autoFocus
              className="pm-input"
              placeholder="Título do novo ticket..."
              value={quickTitle}
              onChange={(e) => setQuickTitle(e.target.value)}
            />
            <div style={{ display: 'flex', gap: 6 }}>
              <select
                className="pm-select"
                style={{ width: 112, padding: '4px 8px', fontSize: 12 }}
                value={quickType}
                onChange={(e) => setQuickType(e.target.value as ItemType)}
              >
                <option value="Task">▪ Task</option>
                <option value="Story">◈ Story</option>
                <option value="Sub-task">↳ Sub-task</option>
                <option value="Bug">● Bug</option>
                <option value="Epic">⚡ Epic</option>
              </select>
              <button type="submit" className="pm-btn pm-btn-primary pm-btn-sm">
                Criar
              </button>
              <button
                type="button"
                className="pm-btn pm-btn-sm"
                onClick={() => setQuickOpen(false)}
              >
                ✕
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};

export const KanbanView: React.FC = () => {
  const currentUser = useAppStore((s) => s.currentUser);
  const spaces = useAppStore((s) => s.spaces);
  const activeSpaceKey = useAppStore((s) => s.activeSpaceKey);
  const schema = useAppStore((s) => s.schema);
  const statuses = schema.statuses;

  const flatItems = useAppStore((s) => s.flatItems);
  const usersDirectory = useAppStore((s) => s.usersDirectory);
  const globalSearch = useAppStore((s) => s.globalSearch);
  const setGlobalSearch = useAppStore((s) => s.setGlobalSearch);
  const kanbanAssigneeFilter = useAppStore((s) => s.kanbanAssigneeFilter);
  const setKanbanAssigneeFilter = useAppStore((s) => s.setKanbanAssigneeFilter);
  const kanbanGroupBy = useAppStore((s) => s.kanbanGroupBy);
  const setKanbanGroupBy = useAppStore((s) => s.setKanbanGroupBy);
  const reorderNoCodeStatuses = useAppStore((s) => s.reorderNoCodeStatuses);
  const setNewStatusModalOpen = useAppStore((s) => s.setNewStatusModalOpen);

  const effectiveRole = resolveEffectiveSpaceRole(
    currentUser,
    schema,
    spaces,
    activeSpaceKey
  );
  const canCustomizeSpace = canCustomizeSpaceRole(effectiveRole);

  const [collapsedLanes, setCollapsedLanes] = useState<Record<string, boolean>>(
    {}
  );
  const [moreUsersOpen, setMoreUsersOpen] = useState(false);
  const [userPickerQuery, setUserPickerQuery] = useState('');
  const moreUsersRef = useRef<HTMLDivElement | null>(null);
  const primaryBoardRef = useRef<HTMLDivElement | null>(null);

  const useColumnFullHeight = kanbanGroupBy === 'none';

  useEffect(() => {
    if (!moreUsersOpen) return;
    const onDown = (e: MouseEvent) => {
      if (
        moreUsersRef.current &&
        !moreUsersRef.current.contains(e.target as Node)
      ) {
        setMoreUsersOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMoreUsersOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [moreUsersOpen]);

  // Ordena colaboradores por volume de tickets no quadro atual (Top 5 visíveis + popover "+N")
  const { visibleAvatars, overflowAvatars } = useMemo(() => {
    const counts = new Map<string, number>();
    flatItems.forEach((it) => {
      if (it.assignee_id) {
        counts.set(it.assignee_id, (counts.get(it.assignee_id) || 0) + 1);
      }
    });
    const sorted = [...usersDirectory].sort((a, b) => {
      const diff = (counts.get(b.id) || 0) - (counts.get(a.id) || 0);
      if (diff !== 0) return diff;
      return a.name.localeCompare(b.name);
    });
    const top = sorted.slice(0, 5);
    if (
      kanbanAssigneeFilter &&
      !top.some((u) => u.id === kanbanAssigneeFilter)
    ) {
      const selected = sorted.find((u) => u.id === kanbanAssigneeFilter);
      if (selected) {
        top.pop();
        top.unshift(selected);
      }
    }
    const topIds = new Set(top.map((u) => u.id));
    return {
      visibleAvatars: top,
      overflowAvatars: sorted.filter((u) => !topIds.has(u.id)),
    };
  }, [usersDirectory, flatItems, kanbanAssigneeFilter]);

  const filteredOverflowUsers = useMemo(() => {
    const q = userPickerQuery.trim().toLowerCase();
    if (!q) return overflowAvatars;
    return overflowAvatars.filter(
      (u) =>
        u.name.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        u.initials.toLowerCase().includes(q)
    );
  }, [overflowAvatars, userPickerQuery]);

  const scrollBoardHorizontally = (delta: number) => {
    if (primaryBoardRef.current) {
      primaryBoardRef.current.scrollBy({ left: delta, behavior: 'smooth' });
    }
  };

  const parentLookup = useMemo(() => {
    const m = new Map<string, WorkItem>();
    flatItems.forEach((it) => m.set(it.id, it));
    return m;
  }, [flatItems]);

  const filteredItems = useMemo(() => {
    const q = globalSearch.trim().toLowerCase();
    return flatItems
      .filter((it) => {
        if (kanbanAssigneeFilter && it.assignee_id !== kanbanAssigneeFilter) {
          return false;
        }
        if (!q) return true;
        return (
          it.code.toLowerCase().includes(q) ||
          it.title.toLowerCase().includes(q) ||
          it.area.toLowerCase().includes(q) ||
          it.status.toLowerCase().includes(q) ||
          it.parent_title.toLowerCase().includes(q) ||
          it.space_key.toLowerCase().includes(q) ||
          (it.space_name || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => a.lexorank - b.lexorank);
  }, [flatItems, globalSearch, kanbanAssigneeFilter]);

  const handleReorderColumn = (fromId: string, toId: string) => {
    if (!canCustomizeSpace) return;
    const ids = statuses.map((s) => s.id);
    const fromIdx = ids.indexOf(fromId);
    const toIdx = ids.indexOf(toId);
    if (fromIdx === -1 || toIdx === -1) return;
    ids.splice(fromIdx, 1);
    ids.splice(toIdx, 0, fromId);
    reorderNoCodeStatuses(ids);
  };

  const swimlanes = useMemo(() => {
    if (kanbanGroupBy === 'none') {
      return [
        {
          id: 'all',
          title: 'Todos os Tickets',
          items: filteredItems,
          preset: undefined as Partial<WorkItem> | undefined,
        },
      ];
    }
    if (kanbanGroupBy === 'epic') {
      const epics = flatItems.filter((x) => x.item_type === 'Epic');
      const lanes = epics.map((ep) => ({
        id: ep.id,
        title: `⚡ ${ep.code} — ${ep.title}`,
        items: filteredItems.filter(
          (x) => x.parent_id === ep.id || x.id === ep.id
        ),
        preset: { parent_id: ep.id } as Partial<WorkItem>,
      }));
      const orphans = filteredItems.filter(
        (x) => !x.parent_id && x.item_type !== 'Epic'
      );
      if (orphans.length > 0) {
        lanes.push({
          id: 'no-epic',
          title: 'Sem Épico Associado',
          items: orphans,
          preset: { parent_id: null },
        });
      }
      return lanes;
    }
    if (kanbanGroupBy === 'assignee') {
      return usersDirectory.map((u) => ({
        id: u.id,
        title: `${u.initials} · ${u.name} (${u.area})`,
        items: filteredItems.filter((x) => x.assignee_id === u.id),
        preset: { assignee_id: u.id } as Partial<WorkItem>,
      }));
    }
    const areas = Array.from(new Set(flatItems.map((x) => x.area || 'Geral')));
    return areas.map((ar) => ({
      id: ar,
      title: `Área: ${ar}`,
      items: filteredItems.filter((x) => (x.area || 'Geral') === ar),
      preset: { area: ar } as Partial<WorkItem>,
    }));
  }, [kanbanGroupBy, filteredItems, flatItems, usersDirectory]);

  return (
    <div
      className={`pm-kanban-wrap ${
        useColumnFullHeight ? 'pm-kanban-mode-column' : 'pm-kanban-mode-page'
      }`}
    >
      <div className="pm-kanban-toolbar">
        <div className="pm-kanban-toolbar-left">
          <div style={{ position: 'relative', width: 184, flexShrink: 0 }}>
            <Search
              size={13}
              style={{
                position: 'absolute',
                left: 10,
                top: 9,
                color: 'var(--muted)',
                pointerEvents: 'none',
              }}
            />
            <input
              className="pm-input"
              style={{
                paddingLeft: 30,
                height: 31,
                borderRadius: 999,
                fontSize: 12,
              }}
              placeholder="Filtrar no quadro..."
              value={globalSearch}
              onChange={(e) => setGlobalSearch(e.target.value)}
            />
          </div>

          <div
            className="pm-avatar-strip"
            role="group"
            aria-label="Filtrar por responsável"
          >
            <button
              type="button"
              className={`pm-btn pm-btn-sm ${kanbanAssigneeFilter === null ? 'pm-btn-primary' : ''}`}
              style={{ borderRadius: 999, height: 24, padding: '0 9px', fontSize: 11.5 }}
              onClick={() => setKanbanAssigneeFilter(null)}
            >
              Todos
            </button>
            {visibleAvatars.map((u) => {
              const active = kanbanAssigneeFilter === u.id;
              return (
                <button
                  key={u.id}
                  type="button"
                  className={`pm-avatar-filter-btn ${active ? 'active' : ''}`}
                  onClick={() =>
                    setKanbanAssigneeFilter(active ? null : u.id)
                  }
                  title={`${u.name} (${u.initials}) — Clique para filtrar`}
                >
                  <UserAvatar
                    name={u.name}
                    initials={u.initials}
                    avatarUrl={u.avatar_url}
                    size={24}
                    fontSize={9.5}
                  />
                </button>
              );
            })}

            {overflowAvatars.length > 0 && (
              <div className="pm-avatar-more-wrap" ref={moreUsersRef}>
                <button
                  type="button"
                  className={`pm-avatar-more-btn ${moreUsersOpen ? 'active' : ''}`}
                  onClick={() => setMoreUsersOpen((v) => !v)}
                  title={`Ver mais ${overflowAvatars.length} colaboradores`}
                >
                  +{overflowAvatars.length}
                </button>

                {moreUsersOpen && (
                  <div className="pm-avatar-more-popover">
                    <input
                      type="search"
                      className="pm-input"
                      style={{ height: 30, fontSize: 12, marginBottom: 6 }}
                      placeholder="Buscar colaborador..."
                      value={userPickerQuery}
                      onChange={(e) => setUserPickerQuery(e.target.value)}
                      autoFocus
                    />
                    <div className="pm-avatar-more-list">
                      {filteredOverflowUsers.map((u) => {
                        const active = kanbanAssigneeFilter === u.id;
                        return (
                          <button
                            key={u.id}
                            type="button"
                            className={`pm-avatar-more-item ${active ? 'active' : ''}`}
                            onClick={() => {
                              setKanbanAssigneeFilter(active ? null : u.id);
                              setMoreUsersOpen(false);
                              setUserPickerQuery('');
                            }}
                          >
                            <UserAvatar
                              name={u.name}
                              initials={u.initials}
                              avatarUrl={u.avatar_url}
                              size={22}
                              fontSize={9}
                            />
                            <span className="pm-avatar-more-name">{u.name}</span>
                          </button>
                        );
                      })}
                      {filteredOverflowUsers.length === 0 && (
                        <div
                          style={{
                            padding: '8px 6px',
                            fontSize: 11.5,
                            color: 'var(--muted)',
                            textAlign: 'center',
                          }}
                        >
                          Nenhum colaborador encontrado
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="pm-kanban-toolbar-right">
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              background: 'var(--surface)',
              border: '1px solid var(--border)',
              borderRadius: 8,
              padding: '0 8px',
              height: 31,
            }}
          >
            <Layers size={13} color="var(--muted)" />
            <span style={{ fontSize: 11.5, color: 'var(--muted)', fontWeight: 600 }}>
              Agrupar:
            </span>
            <select
              aria-label="Agrupar raias do Kanban"
              style={{
                border: 0,
                background: 'transparent',
                color: 'var(--text)',
                fontWeight: 700,
                fontSize: 11.5,
                fontFamily: 'inherit',
                cursor: 'pointer',
              }}
              value={kanbanGroupBy}
              onChange={(e) =>
                setKanbanGroupBy(e.target.value as KanbanGroupBy)
              }
            >
              <option value="none">Nenhum</option>
              <option value="epic">Épico</option>
              <option value="assignee">Responsável</option>
              <option value="area">Área</option>
            </select>
          </div>

          {canCustomizeSpace && (
            <button
              type="button"
              className="pm-btn pm-btn-sm pm-btn-sage-ghost"
              onClick={() => setNewStatusModalOpen(true, null)}
              title="Criar nova etapa/coluna No-Code"
            >
              <Plus size={13} />
              <span>+ Etapa</span>
            </button>
          )}

          {kanbanGroupBy === 'none' && (
            <div className="pm-board-nav-arrows" aria-label="Rolar colunas horizontalmente">
              <button
                type="button"
                className="pm-btn pm-btn-icon pm-btn-xs"
                onClick={() => scrollBoardHorizontally(-300)}
                title="Deslizar colunas para a esquerda"
                aria-label="Colunas anteriores"
              >
                <ChevronLeft size={14} />
              </button>
              <button
                type="button"
                className="pm-btn pm-btn-icon pm-btn-xs"
                onClick={() => scrollBoardHorizontally(300)}
                title="Deslizar colunas para a direita"
                aria-label="Próximas colunas"
              >
                <ChevronRight size={14} />
              </button>
            </div>
          )}
        </div>
      </div>

      <div
        className={
          useColumnFullHeight
            ? 'pm-kanban-lanes-column'
            : 'pm-kanban-lanes-page'
        }
      >
        {swimlanes.map((lane, laneIdx) => {
          const isCollapsed = Boolean(collapsedLanes[lane.id]);
          return (
            <div
              key={lane.id}
              className={`pm-swimlane ${
                useColumnFullHeight ? 'pm-swimlane-fill' : ''
              }`}
            >
              {kanbanGroupBy !== 'none' && (
                <div
                  className="pm-swimlane-hd"
                  onClick={() =>
                    setCollapsedLanes((prev) => ({
                      ...prev,
                      [lane.id]: !prev[lane.id],
                    }))
                  }
                >
                  {isCollapsed ? (
                    <ChevronRight size={15} />
                  ) : (
                    <ChevronDown size={15} />
                  )}
                  <span>{lane.title}</span>
                  <span className="pm-col-count">{lane.items.length} tickets</span>
                </div>
              )}

              {!isCollapsed && (
                <div
                  ref={laneIdx === 0 ? primaryBoardRef : undefined}
                  className={`pm-kanban-board ${
                    useColumnFullHeight
                      ? 'pm-kanban-board-column'
                      : 'pm-kanban-board-page'
                  }`}
                >
                  {statuses.map((st) => (
                    <KanbanColumn
                      key={`${lane.id}-${st.id}`}
                      statusDef={st}
                      items={lane.items.filter((i) => i.status === st.key)}
                      parentLookup={parentLookup}
                      groupPreset={lane.preset}
                      canCustomizeSpace={canCustomizeSpace}
                      onReorderColumn={handleReorderColumn}
                    />
                  ))}

                  {canCustomizeSpace && laneIdx === 0 && (
                    <button
                      type="button"
                      onClick={() => setNewStatusModalOpen(true, null)}
                      title="Adicionar nova coluna / etapa ao quadro Kanban"
                      style={{
                        flex: '0 0 210px',
                        minHeight: 160,
                        borderRadius: 12,
                        border: '2px dashed var(--border)',
                        background: 'transparent',
                        color: 'var(--muted)',
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 8,
                        cursor: 'pointer',
                        fontFamily: 'inherit',
                        fontSize: 12.5,
                        fontWeight: 700,
                        padding: 16,
                      }}
                    >
                      <Plus size={20} />
                      <span>Adicionar Coluna</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
