import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Crosshair,
  GitBranch,
  Link2,
  Plus,
} from 'lucide-react';
import { api } from '../api/client';
import { useAppStore } from '../store/useAppStore';
import type { GanttZoom, ItemType, WorkItem } from '../types/contract';
import {
  addDaysYmd,
  diffDaysYmd,
  formatShortDate,
  getSemanticStatusTheme,
  getTodayBrtYmd,
  getTypeBadge,
} from '../utils/format';

type DragMode = 'move' | 'resize-start' | 'resize-end';

interface ActiveBarDrag {
  itemId: string;
  mode: DragMode;
  startClientX: number;
  origStart: string;
  origDue: string;
  deltaDays: number;
}

const PX_PER_DAY_BY_ZOOM: Record<GanttZoom, number> = {
  today: 54,
  weeks: 24,
  months: 10,
  quarters: 4.5,
};

export const ProjectGanttView: React.FC = () => {
  const treeItems = useAppStore((s) => s.treeItems);
  const flatItems = useAppStore((s) => s.flatItems);
  const statuses = useAppStore((s) => s.schema.statuses);
  const globalSearch = useAppStore((s) => s.globalSearch);
  const ganttZoom = useAppStore((s) => s.ganttZoom);
  const setGanttZoom = useAppStore((s) => s.setGanttZoom);
  const updateWorkItem = useAppStore((s) => s.updateWorkItem);
  const requestStatusTransition = useAppStore((s) => s.requestStatusTransition);
  const openTicketDrawer = useAppStore((s) => s.openTicketDrawer);
  const openCreateModal = useAppStore((s) => s.openCreateModal);
  const pushToast = useAppStore((s) => s.pushToast);
  const activeSpaceKey = useAppStore((s) => s.activeSpaceKey);
  const combinedMode = useAppStore((s) => s.combinedMode);
  const isOfflineFallback = useAppStore((s) => s.isOfflineFallback);
  const refreshWorkspaceSilently = useAppStore(
    (s) => s.refreshWorkspaceSilently
  );

  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [barDrag, setBarDrag] = useState<ActiveBarDrag | null>(null);
  const [linkingFromId, setLinkingFromId] = useState<string | null>(null);
  const [autoCascadeCpm, setAutoCascadeCpm] = useState<boolean>(false);
  const [leftPaneWidth, setLeftPaneWidth] = useState<number>(510);
  const [resizingPane, setResizingPane] = useState<{
    startX: number;
    origW: number;
  } | null>(null);

  useEffect(() => {
    if (!resizingPane) return;
    const onMove = (e: PointerEvent) => {
      const next = Math.max(
        300,
        Math.min(820, resizingPane.origW + (e.clientX - resizingPane.startX))
      );
      setLeftPaneWidth(next);
    };
    const onUp = () => setResizingPane(null);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [resizingPane]);

  const leftScrollRef = useRef<HTMLDivElement | null>(null);
  const rightScrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setExpandedIds((prev) => {
      const next = { ...prev };
      flatItems.forEach((it) => {
        if (next[it.id] === undefined) next[it.id] = true;
      });
      return next;
    });
  }, [flatItems]);

  const rows = useMemo(() => {
    const q = globalSearch.trim().toLowerCase();
    const out: { item: WorkItem; depth: number }[] = [];
    const walk = (nodes: WorkItem[], depth: number) => {
      const sorted = [...nodes].sort((a, b) => a.lexorank - b.lexorank);
      sorted.forEach((n) => {
        const match =
          !q ||
          n.code.toLowerCase().includes(q) ||
          n.title.toLowerCase().includes(q) ||
          (n.children || []).some(
            (c) =>
              c.code.toLowerCase().includes(q) ||
              c.title.toLowerCase().includes(q)
          );
        if (!match) return;
        out.push({ item: n, depth });
        if (n.children && n.children.length > 0 && expandedIds[n.id]) {
          walk(n.children, depth + 1);
        }
      });
    };
    walk(treeItems, 0);
    return out;
  }, [treeItems, expandedIds, globalSearch]);

  const todayYmd = getTodayBrtYmd();
  const pxPerDay = PX_PER_DAY_BY_ZOOM[ganttZoom];

  const { timelineStartYmd, totalDays } = useMemo(() => {
    let minDate = addDaysYmd(todayYmd, -14);
    let maxDate = addDaysYmd(todayYmd, 45);
    flatItems.forEach((it) => {
      const s = (it.start_date || todayYmd).slice(0, 10);
      const e = (it.due_date || s).slice(0, 10);
      if (s < minDate) minDate = s;
      if (e > maxDate) maxDate = e;
    });
    const startPadded = addDaysYmd(minDate, -10);
    const endPadded = addDaysYmd(maxDate, 24);
    const days = Math.max(60, diffDaysYmd(startPadded, endPadded));
    return { timelineStartYmd: startPadded, totalDays: days };
  }, [flatItems, todayYmd]);

  const canvasWidth = Math.round(totalDays * pxPerDay);
  const todayOffsetPx = diffDaysYmd(timelineStartYmd, todayYmd) * pxPerDay;

  const scrollToToday = () => {
    const el = rightScrollRef.current;
    if (!el) return;
    el.scrollTo({
      left: Math.max(0, todayOffsetPx - el.clientWidth / 2),
      behavior: 'smooth',
    });
  };

  useEffect(() => {
    const t = setTimeout(scrollToToday, 80);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ganttZoom]);

  useEffect(() => {
    if (!barDrag) return;
    const onMove = (e: PointerEvent) => {
      const dx = e.clientX - barDrag.startClientX;
      const deltaDays = Math.round(dx / pxPerDay);
      setBarDrag((prev) => (prev ? { ...prev, deltaDays } : null));
    };
    const onUp = () => {
      const snap = barDrag;
      setBarDrag(null);
      if (snap.deltaDays === 0) return;

      let newStart = snap.origStart;
      let newDue = snap.origDue;
      if (snap.mode === 'move') {
        newStart = addDaysYmd(snap.origStart, snap.deltaDays);
        newDue = addDaysYmd(snap.origDue, snap.deltaDays);
      } else if (snap.mode === 'resize-start') {
        const cand = addDaysYmd(snap.origStart, snap.deltaDays);
        newStart = cand <= snap.origDue ? cand : snap.origDue;
      } else if (snap.mode === 'resize-end') {
        const cand = addDaysYmd(snap.origDue, snap.deltaDays);
        newDue = cand >= snap.origStart ? cand : snap.origStart;
      }
      updateWorkItem(snap.itemId, {
        start_date: newStart,
        due_date: newDue,
      });

      if (autoCascadeCpm) {
        const runLocalCascade = async () => {
          const dateMap = new Map<string, { start: string; due: string }>();
          flatItems.forEach((it) => {
            const s = (it.start_date || todayYmd).slice(0, 10);
            const d = (it.due_date || s).slice(0, 10);
            dateMap.set(it.id, { start: s <= d ? s : d, due: d >= s ? d : s });
          });
          dateMap.set(snap.itemId, { start: newStart, due: newDue });

          const queue: string[] = [snap.itemId];
          const visited = new Set<string>();
          const updates: { id: string; start_date: string; due_date: string }[] = [];

          while (queue.length > 0) {
            const predId = queue.shift()!;
            if (visited.has(predId)) continue;
            visited.add(predId);
            const predDates = dateMap.get(predId);
            if (!predDates) continue;

            for (const succ of flatItems) {
              if (!(succ.dependencies || []).includes(predId)) continue;
              const succDates = dateMap.get(succ.id);
              if (!succDates) continue;
              if (succDates.start <= predDates.due) {
                const dur = Math.max(0, diffDaysYmd(succDates.start, succDates.due));
                const nextStart = addDaysYmd(predDates.due, 1);
                const nextDue = addDaysYmd(nextStart, dur);
                dateMap.set(succ.id, { start: nextStart, due: nextDue });
                updates.push({ id: succ.id, start_date: nextStart, due_date: nextDue });
                queue.push(succ.id);
              }
            }
          }

          for (const u of updates) {
            await updateWorkItem(
              u.id,
              { start_date: u.start_date, due_date: u.due_date },
              true
            );
          }
          if (updates.length > 0) {
            pushToast(
              `Cascata CPM (local): ${updates.length} sucessor(es) reajustado(s).`,
              'info'
            );
          }
        };

        if (isOfflineFallback || !activeSpaceKey) {
          void runLocalCascade();
        } else {
          api
            .cascadeGantt(activeSpaceKey, {
              item_id: snap.itemId,
              start_date: newStart,
              due_date: newDue,
            })
            .then((res) => {
              void refreshWorkspaceSilently();
              const count =
                res.cascaded_count ?? res.updated_items?.length ?? 0;
              if (count > 0) {
                pushToast(
                  `Cascata CPM aplicada: ${count} sucessor(es) atualizado(s).`,
                  'success'
                );
              }
            })
            .catch(() => {
              void runLocalCascade();
            });
        }
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [
    barDrag,
    pxPerDay,
    updateWorkItem,
    autoCascadeCpm,
    flatItems,
    todayYmd,
    isOfflineFallback,
    activeSpaceKey,
    refreshWorkspaceSilently,
    pushToast,
  ]);

  const getEffectiveDates = (it: WorkItem): { start: string; due: string } => {
    const rawS = (it.start_date || todayYmd).slice(0, 10);
    const rawE = (it.due_date || rawS).slice(0, 10);
    const origS = rawS <= rawE ? rawS : rawE;
    const origE = rawE >= rawS ? rawE : rawS;
    if (!barDrag || barDrag.itemId !== it.id) {
      return { start: origS, due: origE };
    }
    if (barDrag.mode === 'move') {
      return {
        start: addDaysYmd(origS, barDrag.deltaDays),
        due: addDaysYmd(origE, barDrag.deltaDays),
      };
    }
    if (barDrag.mode === 'resize-start') {
      const c = addDaysYmd(origS, barDrag.deltaDays);
      return { start: c <= origE ? c : origE, due: origE };
    }
    const c = addDaysYmd(origE, barDrag.deltaDays);
    return { start: origS, due: c >= origS ? c : origS };
  };

  const headerTicks = useMemo(() => {
    const stepDays =
      ganttZoom === 'today'
        ? 1
        : ganttZoom === 'weeks'
          ? 7
          : ganttZoom === 'months'
            ? 15
            : 30;
    const list: { label: string; leftPx: number; widthPx: number }[] = [];
    for (let d = 0; d < totalDays; d += stepDays) {
      const dt = addDaysYmd(timelineStartYmd, d);
      list.push({
        label: formatShortDate(dt),
        leftPx: d * pxPerDay,
        widthPx: stepDays * pxPerDay,
      });
    }
    return list;
  }, [ganttZoom, totalDays, timelineStartYmd, pxPerDay]);

  const rowIndexById = useMemo(() => {
    const m = new Map<string, { idx: number; item: WorkItem }>();
    rows.forEach((r, idx) => m.set(r.item.id, { idx, item: r.item }));
    return m;
  }, [rows]);

  const handleBarClickForLink = (targetItem: WorkItem) => {
    if (!linkingFromId) return;
    if (linkingFromId === targetItem.id) {
      setLinkingFromId(null);
      return;
    }
    const currentDeps = targetItem.dependencies || [];
    const exists = currentDeps.includes(linkingFromId);
    const nextDeps = exists
      ? currentDeps.filter((d) => d !== linkingFromId)
      : [...currentDeps, linkingFromId];
    updateWorkItem(targetItem.id, { dependencies: nextDeps });
    pushToast(
      exists
        ? `Dependência removida de ${targetItem.code}.`
        : `Dependência vinculada em ${targetItem.code}!`,
      'info'
    );
    setLinkingFromId(null);
  };

  /**
   * Esteira Semântica de 6 Cores dos 7 Status Padrão no Cronograma Project:
   * - Branco + Borda #CBD5E1: Backlog
   * - Azul (#3B82F6): Análise
   * - Amarelo (#EAB308): Desenvolvimento
   * - Laranja (#EA580C): Teste / Homologação
   * - Verde (#22A06B): Concluído
   * - Vermelho (#DC4C4C): Block / Standby
   */
  const resolveItemSemanticTheme = (it: WorkItem) => {
    const stObj = statuses.find((s) => s.key === it.status);
    if (it.children && it.children.length > 0) {
      if (it.status === 'BLOCKED' || stObj?.sla_behavior === 'paused') {
        return getSemanticStatusTheme('BLOCKED', 'paused', '#DC4C4C');
      }
      if (it.progress_breakdown.done_pct >= 100 || it.status === 'DONE') {
        return getSemanticStatusTheme('DONE', 'completed', '#22A06B');
      }
      if (
        it.status === 'TESTE' ||
        it.status === 'HOMOLOGACAO' ||
        stObj?.sla_behavior === 'review'
      ) {
        return getSemanticStatusTheme(it.status, 'review', '#EA580C');
      }
      if (
        it.progress_breakdown.active_pct > 0 ||
        it.progress_breakdown.done_pct > 0 ||
        it.status === 'DESENVOLVIMENTO'
      ) {
        return getSemanticStatusTheme('DESENVOLVIMENTO', 'active', '#EAB308');
      }
      return getSemanticStatusTheme(
        it.status,
        stObj?.sla_behavior,
        stObj?.color
      );
    }
    return getSemanticStatusTheme(it.status, stObj?.sla_behavior, stObj?.color);
  };

  return (
    <div className="pm-project-wrap">
      {linkingFromId && (
        <div
          style={{
            padding: '7px 22px',
            background: '#EEF0FA',
            borderBottom: '1px solid #D8DCF2',
            color: '#051235',
            fontSize: 12.5,
            fontWeight: 600,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <span>
            Modo Vínculo de Dependência ativo: clique na barra do ticket sucessor
            para conectar ou desconectar.
          </span>
          <button
            type="button"
            className="pm-btn pm-btn-sm"
            onClick={() => setLinkingFromId(null)}
          >
            Cancelar Vínculo
          </button>
        </div>
      )}

      <div
        className="pm-gantt-split"
        style={{ gridTemplateColumns: `${leftPaneWidth}px 6px 1fr` }}
      >
        {/* PAINEL ESQUERDO REDIMENSIONÁVEL */}
        <div className="pm-gantt-left">
          <div
            className="pm-gantt-left-hd"
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 126px 42px',
              padding: '0 12px',
              gap: 8,
            }}
          >
            <span>WBS · Épico / Ticket</span>
            <span>Status / Progresso</span>
            <span>Resp.</span>
          </div>

          <div
            ref={leftScrollRef}
            className="pm-gantt-left-body"
            onScroll={(e) => {
              if (rightScrollRef.current) {
                rightScrollRef.current.scrollTop = e.currentTarget.scrollTop;
              }
            }}
          >
            {rows.map(({ item, depth }) => {
              const typeMeta = getTypeBadge(item.item_type);
              const isEpic =
                item.item_type === 'Epic' || item.children.length > 0;
              const childType: ItemType = item.level === 0 ? 'Task' : 'Sub-task';
              const stTheme = resolveItemSemanticTheme(item);

              return (
                <div
                  key={item.id}
                  className={`pm-gantt-row-left ${item.item_type === 'Epic' ? 'is-epic' : ''}`}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      paddingLeft: depth * 16,
                      minWidth: 0,
                    }}
                  >
                    {item.children.length > 0 ? (
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedIds((p) => ({
                            ...p,
                            [item.id]: !p[item.id],
                          }))
                        }
                        style={{
                          border: 0,
                          background: 'transparent',
                          color: 'var(--muted)',
                          cursor: 'pointer',
                          padding: 0,
                          display: 'inline-flex',
                          flexShrink: 0,
                        }}
                      >
                        {expandedIds[item.id] ? (
                          <ChevronDown size={14} />
                        ) : (
                          <ChevronRight size={14} />
                        )}
                      </button>
                    ) : (
                      <span style={{ width: 14, flexShrink: 0 }} />
                    )}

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
                          flexShrink: 0,
                          lineHeight: 1.3,
                        }}
                      >
                        [{item.space_key}]
                      </span>
                    )}
                    <span
                      title={typeMeta.label}
                      style={{
                        color: 'var(--muted)',
                        fontSize: 11.5,
                        flexShrink: 0,
                      }}
                    >
                      {typeMeta.icon}
                    </span>
                    <span
                      onClick={() => openTicketDrawer(item.id)}
                      style={{
                        fontWeight: 700,
                        fontSize: 11,
                        color: 'var(--accent-link)',
                        cursor: 'pointer',
                        flexShrink: 0,
                      }}
                    >
                      {item.code}
                    </span>
                    <span
                      onClick={() => openTicketDrawer(item.id)}
                      title={item.title}
                      style={{
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        cursor: 'pointer',
                        flex: 1,
                      }}
                    >
                      {item.title}
                    </span>

                    {item.conflicts && item.conflicts.length > 0 && (
                      <span
                        title={item.conflicts.map((c) => c.message).join(' · ')}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 3,
                          fontSize: 9.5,
                          fontWeight: 700,
                          padding: '1px 6px',
                          borderRadius: 999,
                          background: item.conflicts.some(
                            (c) => c.severity === 'critical'
                          )
                            ? '#FEE2E2'
                            : '#FEF3C7',
                          color: item.conflicts.some(
                            (c) => c.severity === 'critical'
                          )
                            ? '#991B1B'
                            : '#92400E',
                          border: `1px solid ${
                            item.conflicts.some((c) => c.severity === 'critical')
                              ? '#FECACA'
                              : '#FDE68A'
                          }`,
                          flexShrink: 0,
                          maxWidth: 150,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        <AlertTriangle size={10} style={{ flexShrink: 0 }} />
                        <span
                          style={{
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                          }}
                        >
                          {item.conflicts[0].message}
                        </span>
                      </span>
                    )}

                    {item.level < 2 && (
                      <button
                        type="button"
                        onClick={() =>
                          openCreateModal({
                            parent_id: item.id,
                            parent_code: item.code,
                            item_type: childType,
                          })
                        }
                        title={`Adicionar ${childType} em ${item.code}`}
                        style={{
                          border: '1px solid var(--border)',
                          background: 'var(--surface)',
                          color: 'var(--muted)',
                          borderRadius: 5,
                          width: 20,
                          height: 20,
                          display: 'inline-grid',
                          placeItems: 'center',
                          cursor: 'pointer',
                          flexShrink: 0,
                        }}
                      >
                        <Plus size={11} />
                      </button>
                    )}
                  </div>

                  <div>
                    {isEpic && item.children.length > 0 ? (
                      <div
                        title={`Concluído ${item.progress_breakdown.done_pct}% · Em andamento ${item.progress_breakdown.active_pct}% · Backlog ${item.progress_breakdown.todo_pct}%`}
                      >
                        <div className="pm-tricolor-bar">
                          <div
                            style={{
                              width: `${item.progress_breakdown.done_pct}%`,
                              background: '#22A06B',
                            }}
                          />
                          <div
                            style={{
                              width: `${item.progress_breakdown.active_pct}%`,
                              background: '#EAB308',
                            }}
                          />
                          <div
                            style={{
                              width: `${item.progress_breakdown.todo_pct}%`,
                              background: '#CBD5E1',
                            }}
                          />
                        </div>
                        <div
                          className="tabular-nums"
                          style={{
                            fontSize: 9.5,
                            color: 'var(--muted)',
                            marginTop: 2,
                            textAlign: 'right',
                            fontWeight: 600,
                          }}
                        >
                          {item.progress_breakdown.done_pct}% concluído
                        </div>
                      </div>
                    ) : (
                      <select
                        className="pm-status-pill-select"
                        style={{
                          width: '100%',
                          fontSize: 10.5,
                          padding: '2px 7px',
                          background: stTheme.bg,
                          color: stTheme.fg,
                          borderColor: stTheme.border,
                        }}
                        value={item.status}
                        onChange={(e) =>
                          requestStatusTransition(item, e.target.value)
                        }
                      >
                        {statuses.map((st) => (
                          <option key={st.key} value={st.key}>
                            {st.label}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>

                  <div style={{ textAlign: 'center' }}>
                    <span
                      className="pm-avatar"
                      title={item.assignee_name}
                      style={{
                        width: 24,
                        height: 24,
                        fontSize: 9.5,
                        background: '#EEF0FA',
                        color: '#051235',
                        border: '1px solid #D8DCF2',
                        boxShadow: 'none',
                      }}
                    >
                      {item.assignee_initials}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* DIVISOR REDIMENSIONÁVEL */}
        <div
          className={`pm-gantt-resizer ${resizingPane ? 'active' : ''}`}
          title="Arraste para aumentar ou diminuir a largura do painel esquerdo"
          onPointerDown={(e) => {
            e.preventDefault();
            setResizingPane({ startX: e.clientX, origW: leftPaneWidth });
          }}
        />

        {/* PAINEL DIREITO: CRONOGRAMA GANTT */}
        <div
          ref={rightScrollRef}
          className="pm-gantt-right"
          onScroll={(e) => {
            if (leftScrollRef.current) {
              leftScrollRef.current.scrollTop = e.currentTarget.scrollTop;
            }
          }}
        >
          <div style={{ width: canvasWidth, minHeight: '100%' }}>
            <div
              className="pm-gantt-right-hd"
              style={{
                position: 'sticky',
                top: 0,
                zIndex: 7,
                width: canvasWidth,
              }}
            >
              {headerTicks.map((tk) => (
                <div
                  key={tk.leftPx}
                  style={{
                    position: 'absolute',
                    left: tk.leftPx,
                    width: tk.widthPx,
                    height: '100%',
                    borderRight: '1px solid var(--border-subtle)',
                    display: 'flex',
                    alignItems: 'center',
                    paddingLeft: 8,
                    fontSize: 10.5,
                  }}
                >
                  {tk.label}
                </div>
              ))}
            </div>

            <div
              className="pm-gantt-canvas"
              style={{
                width: canvasWidth,
                height: Math.max(rows.length * 42, 320),
                backgroundImage:
                  'linear-gradient(to right, var(--border-subtle) 1px, transparent 1px)',
                backgroundSize: `${pxPerDay * (ganttZoom === 'today' ? 1 : 7)}px 100%`,
              }}
            >
              <div
                className="pm-gantt-today-line"
                style={{ left: todayOffsetPx }}
              >
                <span className="pm-gantt-today-tag">HOJE</span>
              </div>

              <svg
                width={canvasWidth}
                height={Math.max(rows.length * 42, 320)}
                style={{
                  position: 'absolute',
                  inset: 0,
                  pointerEvents: 'none',
                  zIndex: 3,
                }}
              >
                <defs>
                  <marker
                    id="pm-arrow-dep"
                    markerWidth="7"
                    markerHeight="7"
                    refX="6"
                    refY="3.5"
                    orient="auto"
                  >
                    <polygon points="0 0, 7 3.5, 0 7" fill="#94A3B8" />
                  </marker>
                </defs>
                {rows.map(({ item }, toIdx) =>
                  (item.dependencies || []).map((depId) => {
                    const pred = rowIndexById.get(depId);
                    if (!pred) return null;
                    const predDates = getEffectiveDates(pred.item);
                    const succDates = getEffectiveDates(item);
                    const x1 =
                      (diffDaysYmd(timelineStartYmd, predDates.due) + 1) *
                      pxPerDay;
                    const y1 = pred.idx * 42 + 21;
                    const x2 =
                      diffDaysYmd(timelineStartYmd, succDates.start) * pxPerDay;
                    const y2 = toIdx * 42 + 21;
                    const midX = x1 + Math.max(12, (x2 - x1) / 2);
                    const d = `M ${x1} ${y1} C ${midX} ${y1}, ${midX} ${y2}, ${x2} ${y2}`;
                    return (
                      <path
                        key={`${depId}->${item.id}`}
                        d={d}
                        fill="none"
                        stroke="#94A3B8"
                        strokeWidth="1.35"
                        markerEnd="url(#pm-arrow-dep)"
                        opacity="0.72"
                      />
                    );
                  })
                )}
              </svg>

              {rows.map(({ item }) => {
                const { start, due } = getEffectiveDates(item);
                const startOffsetDays = diffDaysYmd(timelineStartYmd, start);
                const durationDays = Math.max(1, diffDaysYmd(start, due) + 1);
                const leftPx = startOffsetDays * pxPerDay;
                const widthPx = Math.max(22, durationDays * pxPerDay);
                const barTheme = resolveItemSemanticTheme(item);
                const primaryConflict =
                  item.conflicts && item.conflicts.length > 0
                    ? item.conflicts[0]
                    : null;
                const conflictIsCritical = Boolean(
                  item.conflicts?.some((c) => c.severity === 'critical')
                );

                return (
                  <div
                    key={item.id}
                    className={`pm-gantt-row-right ${item.item_type === 'Epic' ? 'is-epic' : ''}`}
                  >
                    <div
                      className={`pm-gantt-bar ${item.item_type === 'Epic' ? 'epic-bar' : ''}`}
                      style={{
                        left: leftPx,
                        width: widthPx,
                        background: barTheme.bar,
                        color: barTheme.barText,
                        border: primaryConflict
                          ? `1.5px solid ${conflictIsCritical ? '#DC4C4C' : '#D99B26'}`
                          : barTheme.barBorder
                            ? `1.5px solid ${barTheme.barBorder}`
                            : undefined,
                        outline:
                          linkingFromId === item.id
                            ? '2px solid #051235'
                            : undefined,
                      }}
                      title={`${item.code} · ${formatShortDate(start)} → ${formatShortDate(due)}${primaryConflict ? ` · ⚠ ${item.conflicts!.map((c) => c.message).join(' | ')}` : ''} (Arraste para mover, puxe as bordas para ajustar prazo)`}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (linkingFromId) {
                          handleBarClickForLink(item);
                        }
                      }}
                      onDoubleClick={() => openTicketDrawer(item.id)}
                      onPointerDown={(e) => {
                        if (linkingFromId) return;
                        if ((e.target as HTMLElement).dataset.role) return;
                        e.preventDefault();
                        setBarDrag({
                          itemId: item.id,
                          mode: 'move',
                          startClientX: e.clientX,
                          origStart: start,
                          origDue: due,
                          deltaDays: 0,
                        });
                      }}
                    >
                      <div
                        data-role="handle-left"
                        className="pm-gantt-handle left"
                        title="Arraste para alterar Data de Início"
                        onPointerDown={(e) => {
                          e.stopPropagation();
                          e.preventDefault();
                          setBarDrag({
                            itemId: item.id,
                            mode: 'resize-start',
                            startClientX: e.clientX,
                            origStart: start,
                            origDue: due,
                            deltaDays: 0,
                          });
                        }}
                      />

                      <span
                        style={{
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          pointerEvents: 'none',
                        }}
                      >
                        {item.code} · {formatShortDate(start)} →{' '}
                        {formatShortDate(due)}
                      </span>

                      <div
                        data-role="handle-right"
                        className="pm-gantt-handle right"
                        title="Arraste para esticar Data de Entrega"
                        onPointerDown={(e) => {
                          e.stopPropagation();
                          e.preventDefault();
                          setBarDrag({
                            itemId: item.id,
                            mode: 'resize-end',
                            startClientX: e.clientX,
                            origStart: start,
                            origDue: due,
                            deltaDays: 0,
                          });
                        }}
                      />

                      <div
                        data-role="dep-pin"
                        className={`pm-gantt-dep-pin ${linkingFromId === item.id ? 'linking' : ''}`}
                        title="Clique para vincular dependência com outro ticket"
                        onClick={(e) => {
                          e.stopPropagation();
                          setLinkingFromId(
                            linkingFromId === item.id ? null : item.id
                          );
                        }}
                      />
                    </div>

                    {primaryConflict && (
                      <div
                        title={item.conflicts!.map((c) => c.message).join(' · ')}
                        style={{
                          position: 'absolute',
                          left: leftPx + widthPx + 10,
                          top: '50%',
                          transform: 'translateY(-50%)',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          padding: '2px 7px',
                          borderRadius: 999,
                          background: conflictIsCritical
                            ? '#FEE2E2'
                            : '#FEF3C7',
                          color: conflictIsCritical ? '#991B1B' : '#92400E',
                          border: `1px solid ${conflictIsCritical ? '#FECACA' : '#FDE68A'}`,
                          fontSize: 10,
                          fontWeight: 700,
                          whiteSpace: 'nowrap',
                          zIndex: 4,
                          pointerEvents: 'none',
                        }}
                      >
                        <AlertTriangle size={10} />
                        <span>{primaryConflict.message}</span>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* Rodapé com Legenda Semântica da Esteira (6 Cores) + Seletor de Zoom */}
      <div className="pm-gantt-footer-bar">
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 14,
            flexWrap: 'wrap',
            fontSize: 12,
            color: 'var(--muted)',
          }}
        >
          <button
            type="button"
            className="pm-btn pm-btn-sm"
            onClick={scrollToToday}
          >
            <Crosshair size={13} /> Centralizar em Hoje
          </button>

          <button
            type="button"
            className={`pm-btn pm-btn-sm ${autoCascadeCpm ? 'pm-btn-indigo' : ''}`}
            aria-pressed={autoCascadeCpm}
            onClick={() => {
              const next = !autoCascadeCpm;
              setAutoCascadeCpm(next);
              pushToast(
                next
                  ? 'Cascata Auto (CPM) ativada: sucessores serão ajustados ao mover predecessores.'
                  : 'Cascata Auto (CPM) desativada.',
                'info'
              );
            }}
            title="Ao ativar e mover uma barra predecessora, empurra automaticamente os tickets sucessores (CPM)"
          >
            <GitBranch size={13} />
            <span>Cascata Auto (CPM)</span>
          </button>

          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 11,
              flexWrap: 'wrap',
              fontSize: 11.5,
              fontWeight: 600,
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <span
                style={{
                  width: 10,
                  height: 10,
                  borderRadius: '50%',
                  background: '#FFFFFF',
                  border: '1.5px solid #CBD5E1',
                }}
              />
              Backlog
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <span
                style={{
                  width: 9,
                  height: 9,
                  borderRadius: '50%',
                  background: '#3B82F6',
                }}
              />
              Análise
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <span
                style={{
                  width: 9,
                  height: 9,
                  borderRadius: '50%',
                  background: '#EAB308',
                }}
              />
              Desenvolvimento
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <span
                style={{
                  width: 9,
                  height: 9,
                  borderRadius: '50%',
                  background: '#EA580C',
                }}
              />
              Teste / Homologação
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <span
                style={{
                  width: 9,
                  height: 9,
                  borderRadius: '50%',
                  background: '#22A06B',
                }}
              />
              Concluído
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <span
                style={{
                  width: 9,
                  height: 9,
                  borderRadius: '50%',
                  background: '#DC4C4C',
                }}
              />
              Block / Standby
            </span>
          </div>

          <span className="pm-hide-compact" style={{ fontSize: 11.5 }}>
            <Link2
              size={12}
              style={{ verticalAlign: 'middle', marginRight: 4 }}
            />
            Arraste p/ mover · Bordas p/ esticar · Pino ● p/ dependência
          </span>
        </div>

        <div
          className="pm-mode-switcher"
          role="group"
          aria-label="Zoom do Cronograma"
        >
          {(
            [
              { id: 'today', label: 'Hoje' },
              { id: 'weeks', label: 'Semanas' },
              { id: 'months', label: 'Meses' },
              { id: 'quarters', label: 'Trimestres' },
            ] as { id: GanttZoom; label: string }[]
          ).map((z) => (
            <button
              key={z.id}
              type="button"
              className={`pm-mode-tab ${ganttZoom === z.id ? 'active' : ''}`}
              style={{ padding: '4px 11px', fontSize: 12 }}
              onClick={() => setGanttZoom(z.id)}
            >
              {z.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};
