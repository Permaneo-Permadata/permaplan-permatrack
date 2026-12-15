import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  draggable,
  dropTargetForElements,
} from '@atlaskit/pragmatic-drag-and-drop/element/adapter';
import { combine } from '@atlaskit/pragmatic-drag-and-drop/combine';
import {
  ChevronDown,
  ChevronRight,
  ExternalLink,
  GripVertical,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import type { CustomFieldDef, ItemType, WorkItem } from '../types/contract';
import {
  canCustomizeSpaceRole,
  formatDateTime,
  formatHours,
  getAvatarColor,
  getPredictiveSlaRisk,
  getSemanticStatusTheme,
  getTodayBrtYmd,
  getTypeBadge,
  resolveEffectiveSpaceRole,
} from '../utils/format';

type BuiltinColKey =
  | 'NOME_TICKET'
  | 'TICKETS_FILHO'
  | 'AREA'
  | 'RESPONSAVEL'
  | 'STATUS'
  | 'DATA_CRIADO'
  | 'DATA_ATUALIZADO'
  | 'DATA_ENTREGA'
  | 'HORAS_ALOCADAS';

interface GridColDescriptor {
  id: string;
  label: string;
  kind: 'builtin' | 'custom';
  builtinKey?: BuiltinColKey;
  customField?: CustomFieldDef;
}

const DEFAULT_BUILTIN_ORDER: { key: BuiltinColKey; label: string }[] = [
  { key: 'NOME_TICKET', label: 'NOME_TICKET' },
  { key: 'TICKETS_FILHO', label: 'TICKETS_FILHO' },
  { key: 'AREA', label: 'ÁREA' },
  { key: 'RESPONSAVEL', label: 'RESPONSÁVEL' },
  { key: 'STATUS', label: 'STATUS' },
  { key: 'DATA_CRIADO', label: 'DATA_CRIADO' },
  { key: 'DATA_ATUALIZADO', label: 'DATA_ATUALIZADO' },
  { key: 'DATA_ENTREGA', label: 'DATA_ENTREGA' },
  { key: 'HORAS_ALOCADAS', label: 'HORAS_ALOCADAS' },
];

const DraggableHeaderCell: React.FC<{
  col: GridColDescriptor;
  canCustomizeSpace: boolean;
  onReorderCol: (fromId: string, toId: string) => void;
  onDeleteCustomField: (fieldId: string) => void;
}> = ({ col, canCustomizeSpace, onReorderCol, onDeleteCustomField }) => {
  const thRef = useRef<HTMLTableCellElement | null>(null);
  const [over, setOver] = useState(false);

  useEffect(() => {
    const el = thRef.current;
    if (!el || !canCustomizeSpace) return;
    return combine(
      draggable({
        element: el,
        getInitialData: () => ({ type: 'grid-col', colId: col.id }),
      }),
      dropTargetForElements({
        element: el,
        canDrop: ({ source }) =>
          source.data.type === 'grid-col' && source.data.colId !== col.id,
        onDragEnter: () => setOver(true),
        onDragLeave: () => setOver(false),
        onDrop: ({ source }) => {
          setOver(false);
          onReorderCol(source.data.colId as string, col.id);
        },
      })
    );
  }, [col.id, canCustomizeSpace, onReorderCol]);

  return (
    <th
      ref={thRef}
      className={over ? 'drag-over-th' : ''}
      style={{ cursor: canCustomizeSpace ? 'grab' : 'default' }}
      title={canCustomizeSpace ? 'Arraste para reordenar coluna' : undefined}
    >
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
        {canCustomizeSpace && (
          <GripVertical size={12} style={{ opacity: 0.55 }} />
        )}
        {col.label}
        {col.kind === 'custom' && (
          <span
            style={{
              fontSize: 9,
              padding: '1px 5px',
              borderRadius: 4,
              background: '#EEF0FA',
              border: '1px solid #D8DCF2',
              color: '#3A4183',
            }}
          >
            NO-CODE
          </span>
        )}
        {col.kind === 'custom' && col.customField && canCustomizeSpace && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onDeleteCustomField(col.customField!.id);
            }}
            title={`Excluir coluna customizada "${col.customField.label}"`}
            style={{
              border: 0,
              background: 'transparent',
              color: '#B91C1C',
              cursor: 'pointer',
              padding: 2,
              display: 'inline-flex',
              alignItems: 'center',
            }}
          >
            <X size={12} />
          </button>
        )}
      </span>
    </th>
  );
};

const DraggableGridRow: React.FC<{
  item: WorkItem;
  depth: number;
  hasChildren: boolean;
  isExpanded: boolean;
  isSelected: boolean;
  columns: GridColDescriptor[];
  onToggleExpand: (id: string) => void;
  onToggleSelect: (id: string) => void;
  onReorderRow: (fromId: string, toId: string) => void;
}> = ({
  item,
  depth,
  hasChildren,
  isExpanded,
  isSelected,
  columns,
  onToggleExpand,
  onToggleSelect,
  onReorderRow,
}) => {
  const statuses = useAppStore((s) => s.schema.statuses);
  const usersDirectory = useAppStore((s) => s.usersDirectory);
  const updateWorkItem = useAppStore((s) => s.updateWorkItem);
  const requestStatusTransition = useAppStore((s) => s.requestStatusTransition);
  const openTicketDrawer = useAppStore((s) => s.openTicketDrawer);
  const openCreateModal = useAppStore((s) => s.openCreateModal);

  const rowRef = useRef<HTMLTableRowElement | null>(null);
  const [titleDraft, setTitleDraft] = useState(item.title);
  const [areaDraft, setAreaDraft] = useState(item.area);
  const [hoursDraft, setHoursDraft] = useState(String(item.direct_hours ?? 0));

  useEffect(() => {
    setTitleDraft(item.title);
  }, [item.title]);
  useEffect(() => {
    setAreaDraft(item.area);
  }, [item.area]);
  useEffect(() => {
    setHoursDraft(String(item.direct_hours ?? 0));
  }, [item.direct_hours]);

  useEffect(() => {
    const el = rowRef.current;
    if (!el) return;
    return combine(
      draggable({
        element: el,
        getInitialData: () => ({ type: 'grid-row', itemId: item.id }),
      }),
      dropTargetForElements({
        element: el,
        canDrop: ({ source }) =>
          source.data.type === 'grid-row' && source.data.itemId !== item.id,
        onDrop: ({ source }) => {
          onReorderRow(source.data.itemId as string, item.id);
        },
      })
    );
  }, [item.id, onReorderRow]);

  const typeMeta = getTypeBadge(item.item_type);
  const isDone = item.status === 'DONE';
  const statusObj = statuses.find((s) => s.key === item.status);

  const renderCell = (col: GridColDescriptor) => {
    if (col.kind === 'custom' && col.customField) {
      const cf = col.customField;
      const val = item.custom_values?.[cf.field_key];

      const saveCustom = (nextVal: unknown) => {
        updateWorkItem(
          item.id,
          {
            custom_values: {
              ...(item.custom_values || {}),
              [cf.field_key]: nextVal,
            },
          },
          true
        );
      };

      if (cf.field_type === 'boolean') {
        return (
          <input
            type="checkbox"
            checked={Boolean(val)}
            onChange={(e) => saveCustom(e.target.checked)}
          />
        );
      }
      if (cf.field_type === 'enum') {
        return (
          <select
            className="pm-inline-cell-input"
            value={String(val ?? '')}
            onChange={(e) => saveCustom(e.target.value)}
          >
            <option value="">—</option>
            {cf.options.map((opt) => (
              <option key={opt} value={opt}>
                {opt}
              </option>
            ))}
          </select>
        );
      }
      if (cf.field_type === 'number') {
        return (
          <input
            type="number"
            className="pm-inline-cell-input tabular-nums"
            style={{ width: 78 }}
            defaultValue={val !== undefined && val !== null ? String(val) : ''}
            onBlur={(e) =>
              saveCustom(e.target.value === '' ? null : Number(e.target.value))
            }
          />
        );
      }
      if (cf.field_type === 'date') {
        return (
          <input
            type="date"
            className="pm-inline-cell-input tabular-nums"
            value={typeof val === 'string' ? val.slice(0, 10) : ''}
            onChange={(e) => saveCustom(e.target.value)}
          />
        );
      }
      return (
        <input
          type="text"
          className="pm-inline-cell-input"
          defaultValue={val !== undefined && val !== null ? String(val) : ''}
          onBlur={(e) => {
            if (e.target.value !== String(val ?? '')) {
              saveCustom(e.target.value);
            }
          }}
        />
      );
    }

    switch (col.builtinKey) {
      case 'NOME_TICKET':
        return (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              paddingLeft: depth * 22,
              minWidth: 320,
            }}
          >
            {hasChildren ? (
              <button
                type="button"
                onClick={() => onToggleExpand(item.id)}
                style={{
                  border: 0,
                  background: 'transparent',
                  color: 'var(--text)',
                  cursor: 'pointer',
                  padding: 2,
                  display: 'inline-flex',
                }}
                aria-label={isExpanded ? 'Recolher filhos' : 'Expandir filhos'}
              >
                {isExpanded ? (
                  <ChevronDown size={15} />
                ) : (
                  <ChevronRight size={15} />
                )}
              </button>
            ) : (
              <span style={{ width: 19, display: 'inline-block' }} />
            )}

            <span title={typeMeta.label}>{typeMeta.icon}</span>

            <button
              type="button"
              onClick={() => openTicketDrawer(item.id)}
              style={{
                border: 0,
                background: 'transparent',
                color: isDone ? 'var(--muted)' : 'var(--accent-link)',
                fontWeight: 800,
                fontSize: 12,
                textDecoration: isDone ? 'line-through' : 'none',
                cursor: 'pointer',
                padding: 0,
                fontFamily: 'inherit',
              }}
            >
              {item.code}
            </button>

            <input
              className="pm-inline-cell-input"
              style={{ fontWeight: item.level === 0 ? 700 : 500, minWidth: 180 }}
              value={titleDraft}
              onChange={(e) => setTitleDraft(e.target.value)}
              onBlur={() => {
                if (titleDraft.trim() && titleDraft !== item.title) {
                  updateWorkItem(item.id, { title: titleDraft.trim() }, true);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
              }}
            />

            {(() => {
              const slaRisk = getPredictiveSlaRisk(item, statuses);
              if (!slaRisk) return null;
              return (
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
              );
            })()}

            <button
              type="button"
              className="pm-btn pm-btn-icon"
              style={{ width: 24, height: 24, flexShrink: 0 }}
              onClick={() => openTicketDrawer(item.id)}
              title="Abrir Ticket Drawer completo"
            >
              <ExternalLink size={12} />
            </button>
          </div>
        );

      case 'TICKETS_FILHO': {
        const childType: ItemType = item.level === 0 ? 'Task' : 'Sub-task';
        return (
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
            <span className="pm-col-count tabular-nums">
              {item.children.length} {item.children.length === 1 ? 'filho' : 'filhos'}
            </span>
            {item.level < 2 && (
              <button
                type="button"
                className="pm-btn pm-btn-sm pm-btn-sage-ghost"
                style={{ height: 23, padding: '0 6px' }}
                onClick={() =>
                  openCreateModal({
                    parent_id: item.id,
                    parent_code: item.code,
                    item_type: childType,
                  })
                }
                title={`Criar ${childType} vinculado a ${item.code}`}
              >
                <Plus size={12} />
              </button>
            )}
          </div>
        );
      }

      case 'AREA':
        return (
          <input
            list="permaneo-areas-list"
            className="pm-inline-cell-input"
            style={{ width: 135 }}
            value={areaDraft}
            onChange={(e) => setAreaDraft(e.target.value)}
            onBlur={() => {
              if (areaDraft.trim() && areaDraft !== item.area) {
                updateWorkItem(item.id, { area: areaDraft.trim() }, true);
              }
            }}
          />
        );

      case 'RESPONSAVEL':
        return (
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <span
              className="pm-avatar"
              style={{
                width: 22,
                height: 22,
                fontSize: 9.5,
                background: getAvatarColor(item.assignee_initials),
              }}
            >
              {item.assignee_initials}
            </span>
            <select
              className="pm-inline-cell-input"
              style={{ width: 148 }}
              value={item.assignee_id}
              onChange={(e) =>
                updateWorkItem(item.id, { assignee_id: e.target.value }, true)
              }
            >
              {usersDirectory.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </select>
          </div>
        );

      case 'STATUS': {
        const stTheme = getSemanticStatusTheme(
          item.status,
          statusObj?.sla_behavior,
          statusObj?.color
        );
        return (
          <select
            className="pm-status-pill-select"
            style={{
              background: stTheme.bg,
              color: stTheme.fg,
              borderColor: stTheme.border,
            }}
            value={item.status}
            onChange={(e) => requestStatusTransition(item, e.target.value)}
          >
            {statuses.map((st) => (
              <option key={st.key} value={st.key}>
                {st.label}
              </option>
            ))}
          </select>
        );
      }

      case 'DATA_CRIADO':
        return (
          <span className="tabular-nums" style={{ color: 'var(--muted)' }}>
            {formatDateTime(item.created_at)}
          </span>
        );

      case 'DATA_ATUALIZADO':
        return (
          <span className="tabular-nums" style={{ color: 'var(--muted)' }}>
            {formatDateTime(item.updated_at)}
          </span>
        );

      case 'DATA_ENTREGA':
        return (
          <input
            type="date"
            className="pm-inline-cell-input tabular-nums"
            style={{ width: 128 }}
            value={(item.due_date || '').slice(0, 10)}
            onChange={(e) =>
              updateWorkItem(item.id, { due_date: e.target.value }, true)
            }
          />
        );

      case 'HORAS_ALOCADAS':
      default:
        if (hasChildren) {
          return (
            <span
              className="pm-rollup-badge"
              title="Soma Roll-up recursiva automática dos tickets filhos"
            >
              ∑ {formatHours(item.allocated_hours)}
            </span>
          );
        }
        return (
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <input
              type="number"
              step="0.5"
              min="0"
              className="pm-inline-cell-input tabular-nums"
              style={{ width: 68, fontWeight: 700 }}
              value={hoursDraft}
              onChange={(e) => setHoursDraft(e.target.value)}
              onBlur={() => {
                const n = Math.max(0, Number(hoursDraft || 0));
                if (n !== item.direct_hours) {
                  updateWorkItem(item.id, { direct_hours: n }, true);
                }
              }}
            />
            <span style={{ color: 'var(--muted)', fontSize: 11 }}>h</span>
          </div>
        );
    }
  };

  return (
    <tr
      ref={rowRef}
      className={item.item_type === 'Epic' ? 'row-epic' : ''}
    >
      <td style={{ width: 36, textAlign: 'center' }}>
        <input
          type="checkbox"
          checked={isSelected}
          onChange={() => onToggleSelect(item.id)}
          aria-label={`Selecionar ${item.code}`}
        />
      </td>
      {columns.map((col) => (
        <td key={col.id}>{renderCell(col)}</td>
      ))}
      <td />
    </tr>
  );
};

export const GridView: React.FC = () => {
  const currentUser = useAppStore((s) => s.currentUser);
  const spaces = useAppStore((s) => s.spaces);
  const activeSpaceKey = useAppStore((s) => s.activeSpaceKey);
  const schema = useAppStore((s) => s.schema);

  const treeItems = useAppStore((s) => s.treeItems);
  const flatItems = useAppStore((s) => s.flatItems);
  const statuses = schema.statuses;
  const customFields = schema.custom_fields;
  const globalSearch = useAppStore((s) => s.globalSearch);
  const totalRollupHours = useAppStore((s) => s.totalRollupHours);
  const createWorkItem = useAppStore((s) => s.createWorkItem);
  const updateWorkItem = useAppStore((s) => s.updateWorkItem);
  const archiveWorkItem = useAppStore((s) => s.archiveWorkItem);
  const setNewFieldModalOpen = useAppStore((s) => s.setNewFieldModalOpen);
  const reorderNoCodeFields = useAppStore((s) => s.reorderNoCodeFields);
  const deleteCustomField = useAppStore((s) => s.deleteCustomField);

  const effectiveRole = resolveEffectiveSpaceRole(
    currentUser,
    schema,
    spaces,
    activeSpaceKey
  );
  const canCustomizeSpace = canCustomizeSpaceRole(effectiveRole);

  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>({});
  const [colOrderIds, setColOrderIds] = useState<string[]>([]);

  const [quickFooterOpen, setQuickFooterOpen] = useState(false);
  const [quickFooterTitle, setQuickFooterTitle] = useState('');
  const [quickFooterType, setQuickFooterType] = useState<ItemType>('Task');

  useEffect(() => {
    setExpandedIds((prev) => {
      const next = { ...prev };
      flatItems.forEach((it) => {
        if (next[it.id] === undefined && it.level < 2) {
          next[it.id] = true;
        }
      });
      return next;
    });
  }, [flatItems]);

  const allColumns = useMemo<GridColDescriptor[]>(() => {
    const builtins: GridColDescriptor[] = DEFAULT_BUILTIN_ORDER.map((b) => ({
      id: `builtin:${b.key}`,
      label: b.label,
      kind: 'builtin',
      builtinKey: b.key,
    }));
    const extras: GridColDescriptor[] = customFields
      .filter((cf) => cf.show_in_grid !== false)
      .map((cf) => ({
        id: `cf:${cf.id}`,
        label: cf.label.toUpperCase(),
        kind: 'custom',
        customField: cf,
      }));
    const merged = [...builtins, ...extras];
    if (colOrderIds.length === 0) return merged;
    const byId = new Map(merged.map((c) => [c.id, c]));
    const ordered: GridColDescriptor[] = [];
    colOrderIds.forEach((id) => {
      const c = byId.get(id);
      if (c) {
        ordered.push(c);
        byId.delete(id);
      }
    });
    byId.forEach((rem) => ordered.push(rem));
    return ordered;
  }, [customFields, colOrderIds]);

  const handleReorderCol = (fromId: string, toId: string) => {
    if (!canCustomizeSpace) return;
    const ids = allColumns.map((c) => c.id);
    const fromIdx = ids.indexOf(fromId);
    const toIdx = ids.indexOf(toId);
    if (fromIdx === -1 || toIdx === -1) return;
    ids.splice(fromIdx, 1);
    ids.splice(toIdx, 0, fromId);
    setColOrderIds(ids);

    const cfIds = ids
      .filter((x) => x.startsWith('cf:'))
      .map((x) => x.slice(3));
    if (cfIds.length > 1) {
      reorderNoCodeFields(cfIds);
    }
  };

  const handleReorderRow = (fromId: string, toId: string) => {
    const target = flatItems.find((x) => x.id === toId);
    if (!target) return;
    updateWorkItem(fromId, { lexorank: Math.max(1, target.lexorank - 10) }, true);
  };

  const visibleRows = useMemo(() => {
    const q = globalSearch.trim().toLowerCase();
    const out: { item: WorkItem; depth: number }[] = [];

    const matchesSearch = (node: WorkItem): boolean => {
      if (!q) return true;
      if (
        node.code.toLowerCase().includes(q) ||
        node.title.toLowerCase().includes(q) ||
        node.area.toLowerCase().includes(q) ||
        node.assignee_name.toLowerCase().includes(q)
      ) {
        return true;
      }
      return (node.children || []).some(matchesSearch);
    };

    const walk = (nodes: WorkItem[], depth: number) => {
      const sorted = [...nodes].sort((a, b) => a.lexorank - b.lexorank);
      sorted.forEach((n) => {
        if (!matchesSearch(n)) return;
        out.push({ item: n, depth });
        if (n.children && n.children.length > 0 && (expandedIds[n.id] || q)) {
          walk(n.children, depth + 1);
        }
      });
    };

    walk(treeItems, 0);
    return out;
  }, [treeItems, expandedIds, globalSearch]);

  const selectedList = Object.entries(selectedIds)
    .filter(([, v]) => v)
    .map(([k]) => k);

  const toggleAll = () => {
    if (selectedList.length === visibleRows.length && visibleRows.length > 0) {
      setSelectedIds({});
    } else {
      const next: Record<string, boolean> = {};
      visibleRows.forEach(({ item }) => {
        next[item.id] = true;
      });
      setSelectedIds(next);
    }
  };

  const handleBulkStatus = async (statusKey: string) => {
    if (!statusKey) return;
    await Promise.all(
      selectedList.map((id) => updateWorkItem(id, { status: statusKey }, true))
    );
    setSelectedIds({});
  };

  const handleBulkArchive = async () => {
    if (!canCustomizeSpace) return;
    await Promise.all(selectedList.map((id) => archiveWorkItem(id)));
    setSelectedIds({});
  };

  const handleFooterCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickFooterTitle.trim()) return;
    const ok = await createWorkItem({
      title: quickFooterTitle.trim(),
      item_type: quickFooterType,
      start_date: getTodayBrtYmd(),
    });
    if (ok) {
      setQuickFooterTitle('');
      setQuickFooterOpen(false);
    }
  };

  return (
    <div className="pm-grid-wrap">
      <div className="pm-mobile-desktop-hint" role="note">
        Visualização condensada no celular — deslize horizontalmente ou use a aba Cards para ações rápidas.
      </div>

      <datalist id="permaneo-areas-list">
        <option value="Dados & IA" />
        <option value="Governança Dados" />
        <option value="Sistemas" />
        <option value="Permatech" />
        <option value="Comercial" />
        <option value="Financeiro" />
      </datalist>

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 10,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button
            type="button"
            className="pm-btn pm-btn-sm"
            onClick={() => {
              const all: Record<string, boolean> = {};
              flatItems.forEach((x) => {
                all[x.id] = true;
              });
              setExpandedIds(all);
            }}
          >
            Expandir 3 Níveis (v)
          </button>
          <button
            type="button"
            className="pm-btn pm-btn-sm"
            onClick={() => setExpandedIds({})}
          >
            Recolher Árvore (&gt;)
          </button>

          {selectedList.length > 0 && (
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8,
                padding: '3px 10px',
                borderRadius: 8,
                background: '#EEF0FA',
                border: '1px solid #D8DCF2',
                color: '#051235',
              }}
            >
              <strong style={{ fontSize: 12 }}>
                {selectedList.length} selecionado(s)
              </strong>
              <select
                className="pm-select"
                style={{ width: 155, height: 27, padding: '2px 6px', fontSize: 11.5 }}
                defaultValue=""
                onChange={(e) => handleBulkStatus(e.target.value)}
              >
                <option value="" disabled>
                  Mover status em lote...
                </option>
                {statuses.map((st) => (
                  <option key={st.key} value={st.key}>
                    {st.label}
                  </option>
                ))}
              </select>
              {canCustomizeSpace && (
                <button
                  type="button"
                  className="pm-btn pm-btn-sm"
                  style={{ color: '#B91C1C' }}
                  onClick={handleBulkArchive}
                >
                  <Trash2 size={12} /> Arquivar
                </button>
              )}
            </div>
          )}
        </div>

        {canCustomizeSpace && (
          <button
            type="button"
            className="pm-btn pm-btn-sage-ghost pm-btn-sm"
            onClick={() => setNewFieldModalOpen(true)}
          >
            <Plus size={13} />
            <span>[+ Coluna] No-Code</span>
          </button>
        )}
      </div>

      <div className="pm-grid-table-container">
        <table className="pm-grid-table">
          <thead>
            <tr>
              <th style={{ width: 36, textAlign: 'center', cursor: 'default' }}>
                <input
                  type="checkbox"
                  checked={
                    visibleRows.length > 0 &&
                    selectedList.length === visibleRows.length
                  }
                  onChange={toggleAll}
                  aria-label="Selecionar todos os itens visíveis"
                />
              </th>
              {allColumns.map((col) => (
                <DraggableHeaderCell
                  key={col.id}
                  col={col}
                  canCustomizeSpace={canCustomizeSpace}
                  onReorderCol={handleReorderCol}
                  onDeleteCustomField={(fieldId) => {
                    if (activeSpaceKey) {
                      deleteCustomField(activeSpaceKey, fieldId);
                    }
                  }}
                />
              ))}
              <th style={{ width: canCustomizeSpace ? 110 : 18, cursor: 'default' }}>
                {canCustomizeSpace && (
                  <button
                    type="button"
                    className="pm-btn pm-btn-sm pm-btn-sage-ghost"
                    onClick={() => setNewFieldModalOpen(true)}
                  >
                    + Coluna
                  </button>
                )}
              </th>
            </tr>
          </thead>
          <tbody>
            {visibleRows.map(({ item, depth }) => (
              <DraggableGridRow
                key={item.id}
                item={item}
                depth={depth}
                hasChildren={Boolean(item.children && item.children.length > 0)}
                isExpanded={Boolean(expandedIds[item.id])}
                isSelected={Boolean(selectedIds[item.id])}
                columns={allColumns}
                onToggleExpand={(id) =>
                  setExpandedIds((p) => ({ ...p, [id]: !p[id] }))
                }
                onToggleSelect={(id) =>
                  setSelectedIds((p) => ({ ...p, [id]: !p[id] }))
                }
                onReorderRow={handleReorderRow}
              />
            ))}
          </tbody>
        </table>
      </div>

      {/* Rodapé + Criar & Contador */}
      <div className="pm-grid-footer">
        <div>
          {!quickFooterOpen ? (
            <button
              type="button"
              className="pm-btn pm-btn-sm pm-btn-primary"
              onClick={() => setQuickFooterOpen(true)}
            >
              <Plus size={14} /> + Criar
            </button>
          ) : (
            <form
              onSubmit={handleFooterCreate}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}
            >
              <select
                className="pm-select"
                style={{ width: 115, height: 30, padding: '2px 6px' }}
                value={quickFooterType}
                onChange={(e) => setQuickFooterType(e.target.value as ItemType)}
              >
                <option value="Epic">⚡ Epic</option>
                <option value="Task">▪ Task</option>
                <option value="Story">◈ Story</option>
                <option value="Bug">● Bug</option>
                <option value="Sub-task">↳ Sub-task</option>
              </select>
              <input
                autoFocus
                className="pm-input"
                style={{ width: 280, height: 30 }}
                placeholder="Digite o título e pressione Enter..."
                value={quickFooterTitle}
                onChange={(e) => setQuickFooterTitle(e.target.value)}
              />
              <button type="submit" className="pm-btn pm-btn-primary pm-btn-sm">
                Salvar
              </button>
              <button
                type="button"
                className="pm-btn pm-btn-sm"
                onClick={() => setQuickFooterOpen(false)}
              >
                Cancelar
              </button>
            </form>
          )}
        </div>

        <div
          className="tabular-nums"
          style={{ display: 'flex', alignItems: 'center', gap: 16, fontWeight: 700 }}
        >
          <span style={{ color: 'var(--muted)' }}>
            Exibindo{' '}
            <strong style={{ color: 'var(--text)' }}>{visibleRows.length}</strong> de{' '}
            {flatItems.length} tickets
          </span>
          <span className="pm-rollup-badge">
            Total Alocado: {formatHours(totalRollupHours)}
          </span>
        </div>
      </div>
    </div>
  );
};
