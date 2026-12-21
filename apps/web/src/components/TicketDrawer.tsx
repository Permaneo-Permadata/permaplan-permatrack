import React, { useEffect, useRef, useState } from 'react';
import {
  draggable,
  dropTargetForElements,
} from '@atlaskit/pragmatic-drag-and-drop/element/adapter';
import { combine } from '@atlaskit/pragmatic-drag-and-drop/combine';
import {
  AlertTriangle,
  Bold,
  Bot,
  CheckCircle2,
  CheckSquare,
  Code,
  Download,
  Flag,
  GitMerge,
  GitPullRequest,
  GripVertical,
  Heading2,
  HelpCircle,
  History,
  Italic,
  MessageSquare,
  Paperclip,
  Plus,
  Quote,
  Send,
  Sparkles,
  Trash2,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import { api, formatUserError } from '../api/client';
import {
  FALLBACK_COMMENTS,
  FALLBACK_LEDGER,
} from '../api/fallbackData';
import { useAppStore } from '../store/useAppStore';
import type {
  AgentRunEventType,
  CardPlanResponse,
  Comment,
  CustomFieldDef,
  ItemType,
  LedgerEvent,
  Priority,
  WorkItem,
  WorkItemAttachment,
} from '../types/contract';
import {
  canCustomizeSpaceRole,
  formatDateTime,
  formatHours,
  getAvatarColor,
  getPriorityMeta,
  getSlaBadge,
  getTodayBrtYmd,
  getTypeBadge,
  resolveEffectiveSpaceRole,
} from '../utils/format';
import { MarkdownView } from '../utils/markdown';

const ReorderableCustomFieldItem: React.FC<{
  field: CustomFieldDef;
  value: unknown;
  canCustomizeSpace: boolean;
  onSaveValue: (val: unknown) => void;
  onReorder: (fromId: string, toId: string) => void;
  onDelete: (fieldId: string) => void;
}> = ({
  field,
  value,
  canCustomizeSpace,
  onSaveValue,
  onReorder,
  onDelete,
}) => {
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el || !canCustomizeSpace) return;
    return combine(
      draggable({
        element: el,
        getInitialData: () => ({ type: 'studio-cf', fieldId: field.id }),
      }),
      dropTargetForElements({
        element: el,
        canDrop: ({ source }) =>
          source.data.type === 'studio-cf' && source.data.fieldId !== field.id,
        onDrop: ({ source }) => {
          onReorder(source.data.fieldId as string, field.id);
        },
      })
    );
  }, [field.id, canCustomizeSpace, onReorder]);

  return (
    <div
      ref={ref}
      className={`pm-studio-field ${canCustomizeSpace ? 'draggable-cf' : ''}`}
    >
      <div className="pm-studio-label">
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          {canCustomizeSpace && <GripVertical size={12} />}
          {field.label}
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <span style={{ fontSize: 9, color: 'var(--accent-link)' }}>
            {field.field_type}
          </span>
          {canCustomizeSpace && (
            <button
              type="button"
              onClick={() => onDelete(field.id)}
              title={`Excluir campo "${field.label}"`}
              style={{
                border: 0,
                background: 'transparent',
                color: '#B91C1C',
                cursor: 'pointer',
                padding: 0,
                display: 'inline-flex',
              }}
            >
              <Trash2 size={11} />
            </button>
          )}
        </span>
      </div>

      {field.field_type === 'enum' ? (
        <select
          className="pm-select"
          value={String(value ?? '')}
          onChange={(e) => onSaveValue(e.target.value)}
        >
          <option value="">— Selecionar —</option>
          {field.options.map((opt) => (
            <option key={opt} value={opt}>
              {opt}
            </option>
          ))}
        </select>
      ) : field.field_type === 'boolean' ? (
        <label
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 8,
            fontSize: 12.5,
            cursor: 'pointer',
          }}
        >
          <input
            type="checkbox"
            checked={Boolean(value)}
            onChange={(e) => onSaveValue(e.target.checked)}
          />
          <span>{value ? 'Sim (Ativo)' : 'Não'}</span>
        </label>
      ) : field.field_type === 'number' ? (
        <input
          type="number"
          className="pm-input tabular-nums"
          defaultValue={value !== undefined && value !== null ? String(value) : ''}
          onBlur={(e) =>
            onSaveValue(e.target.value === '' ? null : Number(e.target.value))
          }
        />
      ) : field.field_type === 'date' ? (
        <input
          type="date"
          className="pm-input tabular-nums"
          value={typeof value === 'string' ? value.slice(0, 10) : ''}
          onChange={(e) => onSaveValue(e.target.value)}
        />
      ) : (
        <input
          type="text"
          className="pm-input"
          defaultValue={value !== undefined && value !== null ? String(value) : ''}
          onBlur={(e) => {
            if (e.target.value !== String(value ?? '')) {
              onSaveValue(e.target.value);
            }
          }}
        />
      )}
    </div>
  );
};

export const TicketDrawer: React.FC = () => {
  const activeTicketId = useAppStore((s) => s.activeTicketId);
  const drawerRefreshTick = useAppStore((s) => s.drawerRefreshTick);
  const closeTicketDrawer = useAppStore((s) => s.closeTicketDrawer);
  const openTicketDrawer = useAppStore((s) => s.openTicketDrawer);
  const flatItems = useAppStore((s) => s.flatItems);
  const spaces = useAppStore((s) => s.spaces);
  const activeSpaceKey = useAppStore((s) => s.activeSpaceKey);
  const schema = useAppStore((s) => s.schema);
  const statuses = schema.statuses;
  const priorities = schema.priorities;
  const customFields = schema.custom_fields;
  const usersDirectory = useAppStore((s) => s.usersDirectory);
  const currentUser = useAppStore((s) => s.currentUser);
  const isOfflineFallback = useAppStore((s) => s.isOfflineFallback);

  const updateWorkItem = useAppStore((s) => s.updateWorkItem);
  const requestStatusTransition = useAppStore((s) => s.requestStatusTransition);
  const createWorkItem = useAppStore((s) => s.createWorkItem);
  const archiveWorkItem = useAppStore((s) => s.archiveWorkItem);
  const deleteWorkItemPermanently = useAppStore(
    (s) => s.deleteWorkItemPermanently
  );
  const setNewFieldModalOpen = useAppStore((s) => s.setNewFieldModalOpen);
  const setPrioritiesModalOpen = useAppStore((s) => s.setPrioritiesModalOpen);
  const reorderNoCodeFields = useAppStore((s) => s.reorderNoCodeFields);
  const deleteCustomField = useAppStore((s) => s.deleteCustomField);
  const refreshWorkspaceSilently = useAppStore(
    (s) => s.refreshWorkspaceSilently
  );
  const setFinOpsStatus = useAppStore((s) => s.setFinOpsStatus);
  const loadFinOpsStatus = useAppStore((s) => s.loadFinOpsStatus);
  const pushToast = useAppStore((s) => s.pushToast);

  const effectiveRole = resolveEffectiveSpaceRole(
    currentUser,
    schema,
    spaces,
    activeSpaceKey
  );
  const canCustomizeSpace = canCustomizeSpaceRole(effectiveRole);

  const localItem = flatItems.find(
    (x) => x.id === activeTicketId || x.code === activeTicketId
  );

  const [detailItem, setDetailItem] = useState<WorkItem | null>(
    localItem || null
  );
  const [comments, setComments] = useState<Comment[]>([]);
  const [attachments, setAttachments] = useState<WorkItemAttachment[]>([]);
  const [uploadingAtt, setUploadingAtt] = useState(false);
  const attInputRef = useRef<HTMLInputElement | null>(null);
  const [ledger, setLedger] = useState<LedgerEvent[]>([]);
  const [subtasks, setSubtasks] = useState<WorkItem[]>([]);

  const [titleDraft, setTitleDraft] = useState('');
  const [descDraft, setDescDraft] = useState('');
  const [editorMode, setEditorMode] = useState<'split' | 'write' | 'preview'>(
    'preview'
  );
  const [activeBottomTab, setActiveBottomTab] = useState<'comments' | 'ledger'>(
    'comments'
  );
  const [commentBody, setCommentBody] = useState('');
  const [newSubTitle, setNewSubTitle] = useState('');

  // F2: Planner IA state
  const [plannerLoading, setPlannerLoading] = useState(false);
  const [plannerApplying, setPlannerApplying] = useState(false);
  const [planResult, setPlanResult] = useState<CardPlanResponse | null>(null);
  const [selectedPlanSubs, setSelectedPlanSubs] = useState<
    Record<number, boolean>
  >({});

  // F5: Agent Run / PR Simulator state
  const [simulatingEvent, setSimulatingEvent] =
    useState<AgentRunEventType | null>(null);

  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const descRef = useRef<HTMLTextAreaElement | null>(null);
  const lastLoadedTicketIdRef = useRef<string | null>(null);

  useEffect(() => {
    setPlanResult(null);
    setSelectedPlanSubs({});
  }, [activeTicketId]);

  useEffect(() => {
    if (!activeTicketId) {
      setDetailItem(null);
      lastLoadedTicketIdRef.current = null;
      return;
    }
    const isTicketSwitch = lastLoadedTicketIdRef.current !== activeTicketId;
    lastLoadedTicketIdRef.current = activeTicketId;

    const found = flatItems.find(
      (x) => x.id === activeTicketId || x.code === activeTicketId
    );
    if (found) {
      setDetailItem(found);
      if (isTicketSwitch || document.activeElement !== titleInputRef.current) {
        setTitleDraft(found.title);
      }
      if (isTicketSwitch || document.activeElement !== descRef.current) {
        setDescDraft(found.description || '');
      }
      setSubtasks(flatItems.filter((c) => c.parent_id === found.id));
    }

    const targetId = found?.id || activeTicketId;
    if (isOfflineFallback) {
      setComments(FALLBACK_COMMENTS[targetId] || []);
      setLedger(FALLBACK_LEDGER[targetId] || []);
      setAttachments([]);
      return;
    }

    let cancelled = false;
    api
      .listAttachments(targetId)
      .then((atts) => {
        if (!cancelled) setAttachments(atts);
      })
      .catch(() => {
        if (!cancelled) setAttachments([]);
      });
    api
      .getItemDetail(targetId)
      .then((res) => {
        if (cancelled) return;
        setDetailItem(res.item);
        if (document.activeElement !== titleInputRef.current) {
          setTitleDraft(res.item.title);
        }
        if (document.activeElement !== descRef.current) {
          setDescDraft(res.item.description || '');
        }
        setComments(res.comments);
        setLedger(res.ledger);
        setSubtasks(res.subtasks);
      })
      .catch(() => {
        // keep optimistic local item
      });

    return () => {
      cancelled = true;
    };
  }, [activeTicketId, drawerRefreshTick, isOfflineFallback, flatItems]);

  if (!activeTicketId || !detailItem) return null;

  const item = localItem ? { ...detailItem, ...localItem } : detailItem;
  const parentItem = item.parent_id
    ? flatItems.find((x) => x.id === item.parent_id)
    : undefined;
  const grandParent = parentItem?.parent_id
    ? flatItems.find((x) => x.id === parentItem.parent_id)
    : undefined;

  const typeMeta = getTypeBadge(item.item_type);
  const slaMeta = getSlaBadge(item.sla_status);

  const hasCurrentPrio = priorities.some(
    (p) => p.key.toLowerCase() === String(item.priority || '').toLowerCase()
  );
  const currentPrioMeta = getPriorityMeta(item.priority, priorities);

  const insertMarkdownSnippet = (prefix: string, suffix = '') => {
    const ta = descRef.current;
    if (!ta) {
      setDescDraft((d) => `${d}${prefix}${suffix}`);
      return;
    }
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    const selected = descDraft.slice(start, end) || 'texto';
    const next =
      descDraft.slice(0, start) +
      prefix +
      selected +
      suffix +
      descDraft.slice(end);
    setDescDraft(next);
    setTimeout(() => {
      ta.focus();
      ta.setSelectionRange(
        start + prefix.length,
        start + prefix.length + selected.length
      );
    }, 10);
  };

  const handleSaveDescription = async () => {
    if (descDraft !== item.description) {
      await updateWorkItem(item.id, { description: descDraft });
    }
  };

  const handleAddSubtask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSubTitle.trim()) return;
    const childType: ItemType = item.level === 0 ? 'Task' : 'Sub-task';
    const created = await createWorkItem({
      title: newSubTitle.trim(),
      item_type: childType,
      parent_id: item.id,
      area: item.area,
      start_date: getTodayBrtYmd(),
    });
    if (created) {
      setNewSubTitle('');
      setSubtasks((prev) => [...prev, created]);
    }
  };

  const handlePostComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!commentBody.trim()) return;
    if (isOfflineFallback) {
      const c: Comment = {
        id: `cm_${Date.now()}`,
        item_id: item.id,
        author_id: currentUser.id,
        author_name: currentUser.name,
        author_initials: currentUser.initials,
        body: commentBody.trim(),
        created_at: new Date().toISOString(),
      };
      setComments((p) => [...p, c]);
      setCommentBody('');
      pushToast('Comentário publicado.', 'success');
      return;
    }
    try {
      await api.addComment(item.id, commentBody.trim());
      setCommentBody('');
      const refreshed = await api.getItemDetail(item.id);
      setComments(refreshed.comments);
      setLedger(refreshed.ledger);
      pushToast('Comentário registrado no Ledger!', 'success');
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Erro ao enviar comentário';
      pushToast(msg, 'error');
    }
  };

  const handleReorderStudioFields = (fromId: string, toId: string) => {
    if (!canCustomizeSpace) return;
    const ids = customFields.map((f) => f.id);
    const fromIdx = ids.indexOf(fromId);
    const toIdx = ids.indexOf(toId);
    if (fromIdx === -1 || toIdx === -1) return;
    ids.splice(fromIdx, 1);
    ids.splice(toIdx, 0, fromId);
    reorderNoCodeFields(ids);
  };

  // F2: Planner IA — gerar especificação, DoD e subtarefas
  const handleRunCardPlanner = async () => {
    if (plannerLoading) return;
    setPlannerLoading(true);
    try {
      const res = await api.planWorkItem(item.id);
      setPlanResult(res);
      const initSel: Record<number, boolean> = {};
      (res.suggested_subtasks || []).forEach((_, idx) => {
        initSel[idx] = true;
      });
      setSelectedPlanSubs(initSel);
      if (res.spend_24h) {
        setFinOpsStatus(res.spend_24h);
      } else {
        void loadFinOpsStatus();
      }
      pushToast(
        `Planner IA estruturou ${item.code} (${(res.suggested_subtasks || []).length} subtarefas sugeridas).`,
        'success'
      );
    } catch (err) {
      pushToast(
        formatUserError(err, 'Erro ao executar Planner IA no ticket.'),
        'error'
      );
    } finally {
      setPlannerLoading(false);
    }
  };

  const handleApplyCardPlan = async () => {
    if (!planResult || plannerApplying) return;
    const chosenSubtasks = (planResult.suggested_subtasks || []).filter(
      (_, idx) => selectedPlanSubs[idx] ?? true
    );
    setPlannerApplying(true);
    try {
      const res = await api.applyWorkItemPlan(item.id, {
        refined_description: planResult.refined_description,
        acceptance_criteria: planResult.acceptance_criteria || [],
        suggested_touches: planResult.suggested_touches || [],
        subtasks: chosenSubtasks,
      });
      if (res.item) {
        setDetailItem(res.item);
        setDescDraft(res.item.description || '');
      }
      const refreshed = await api.getItemDetail(item.id);
      setDetailItem(refreshed.item);
      setDescDraft(refreshed.item.description || '');
      setComments(refreshed.comments);
      setLedger(refreshed.ledger);
      setSubtasks(refreshed.subtasks);
      await refreshWorkspaceSilently();
      setPlanResult(null);
      pushToast(
        `Escopo & DoD aplicados em ${item.code} (+${(res.created_subtasks || []).length} subtarefas criadas)!`,
        'success'
      );
    } catch (err) {
      pushToast(
        formatUserError(err, 'Erro ao aplicar plano estruturado.'),
        'error'
      );
    } finally {
      setPlannerApplying(false);
    }
  };

  // F5: Simulador Webhook GitHub PR / Agent Run
  const handleSimulateAgentRun = async (eventType: AgentRunEventType) => {
    if (simulatingEvent) return;
    setSimulatingEvent(eventType);
    const slug = (item.code || item.id).toLowerCase().replace(/[^a-z0-9-]+/g, '-');
    const presets: Record<
      AgentRunEventType,
      {
        summary: string;
        duration_mins: number;
        commits: string[];
        tokens_in: number;
        tokens_out: number;
        cost_usd: number;
      }
    > = {
      pr_opened: {
        summary: `PR aberta para ${item.code} aguardando revisão técnica e homologação.`,
        duration_mins: 60,
        commits: [
          `feat(${slug}): implement core changes`,
          `test(${slug}): add automated checks`,
        ],
        tokens_in: 14200,
        tokens_out: 2800,
        cost_usd: 0.028,
      },
      pr_merged: {
        summary: `PR mergeada em main com CI verde para ${item.code}; horas lançadas no PermaTrack.`,
        duration_mins: 90,
        commits: [
          `feat(${slug}): finalize delivery`,
          `test(${slug}): 100% deterministic assertions green`,
        ],
        tokens_in: 18400,
        tokens_out: 3400,
        cost_usd: 0.042,
      },
      agent_completed: {
        summary: `Agente concluiu entrega de ${item.code} com sucesso.`,
        duration_mins: 75,
        commits: [`feat(${slug}): agent run completed`],
        tokens_in: 12000,
        tokens_out: 2100,
        cost_usd: 0.022,
      },
      agent_failed: {
        summary: `Agente bloqueado em ${item.code}: falha na validação determinística N0 (requer revisão humana).`,
        duration_mins: 30,
        commits: [`chore(${slug}): partial diagnostics logged`],
        tokens_in: 9500,
        tokens_out: 1400,
        cost_usd: 0.015,
      },
    };
    const cfg = presets[eventType];
    try {
      const res = await api.triggerAgentRunWebhook({
        item_id: item.id,
        item_code: item.code,
        event_type: eventType,
        agent_name: 'permaplan-dev-automation',
        branch: `harn/${slug}`,
        pr_url: `https://github.com/Permaneo-Permadata/permaplan-permatrack/pull/${Math.floor(40 + (item.code.length * 7) % 50)}`,
        commits: cfg.commits,
        tokens_in: cfg.tokens_in,
        tokens_out: cfg.tokens_out,
        cost_usd: cfg.cost_usd,
        duration_mins: cfg.duration_mins,
        summary: cfg.summary,
      });
      const refreshed = await api.getItemDetail(item.id);
      setDetailItem(refreshed.item);
      setComments(refreshed.comments);
      setLedger(refreshed.ledger);
      setSubtasks(refreshed.subtasks);
      await refreshWorkspaceSilently();
      const wlNote = res.worklog
        ? ` · PermaTrack: ${res.worklog.allocated_hours}h em rascunho`
        : '';
      pushToast(
        `Webhook ${eventType} aplicado em ${item.code} → ${refreshed.item.status}${wlNote}`,
        eventType === 'agent_failed' ? 'warning' : 'success'
      );
    } catch (err) {
      pushToast(
        formatUserError(err, 'Falha ao simular webhook Agent Run.'),
        'error'
      );
    } finally {
      setSimulatingEvent(null);
    }
  };

  const candidateParents = flatItems.filter(
    (x) => x.id !== item.id && x.level < 2
  );

  return (
    <div
      className="pm-drawer-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) closeTicketDrawer();
      }}
    >
      <aside className="pm-ticket-drawer" aria-label={`Detalhes do ticket ${item.code}`}>
        {/* TOPO COM BREADCRUMB PAI -> FILHO */}
        <div className="pm-drawer-hd">
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 7,
              flexWrap: 'wrap',
              fontSize: 12.5,
            }}
          >
            {grandParent && (
              <>
                <button
                  type="button"
                  className="pm-cite-pill"
                  onClick={() => openTicketDrawer(grandParent.id)}
                >
                  {getTypeBadge(grandParent.item_type).icon} {grandParent.code}
                </button>
                <span>/</span>
              </>
            )}
            {parentItem && (
              <>
                <button
                  type="button"
                  className="pm-cite-pill"
                  onClick={() => openTicketDrawer(parentItem.id)}
                >
                  {getTypeBadge(parentItem.item_type).icon} {parentItem.code} —{' '}
                  {parentItem.title.slice(0, 28)}
                </button>
                <span>/</span>
              </>
            )}
            <strong style={{ color: 'var(--accent-link)' }}>
              {typeMeta.icon} {item.code}
            </strong>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="pm-btn pm-btn-sm pm-btn-indigo"
              onClick={handleRunCardPlanner}
              disabled={plannerLoading}
              title="Gerar especificação refinada, checklist Definition of Done e subtarefas com IA (F2)"
            >
              <Sparkles size={13} />
              <span>
                {plannerLoading
                  ? 'Estruturando...'
                  : 'Estruturar com IA (Planner)'}
              </span>
            </button>
            {canCustomizeSpace && (
              <>
                <button
                  type="button"
                  className="pm-btn pm-btn-sm"
                  style={{ color: '#92400E' }}
                  onClick={() => archiveWorkItem(item.id)}
                  title="Arquivar ticket (oculta do quadro sem apagar do histórico)"
                >
                  <Trash2 size={13} /> Arquivar
                </button>
                <button
                  type="button"
                  className="pm-btn pm-btn-sm"
                  style={{
                    color: '#FFFFFF',
                    background: '#DC4C4C',
                    borderColor: '#B91C1C',
                  }}
                  onClick={() => {
                    const ok = window.confirm(
                      `Excluir definitivamente ${item.code} e todos os seus itens filhos, anexos e comentários? Esta ação não pode ser desfeita.`
                    );
                    if (ok) {
                      void deleteWorkItemPermanently(item.id);
                    }
                  }}
                  title="Excluir ticket permanentemente do banco de dados"
                >
                  <Trash2 size={13} /> Excluir definitivamente
                </button>
              </>
            )}
            <button
              type="button"
              className="pm-btn pm-btn-icon"
              onClick={closeTicketDrawer}
              aria-label="Fechar Ticket Drawer"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        <div className="pm-drawer-body">
          {/* COLUNA PRINCIPAL */}
          <div className="pm-drawer-main">
            <input
              ref={titleInputRef}
              className="pm-input"
              maxLength={255}
              style={{
                fontSize: 20,
                fontWeight: 800,
                border: '1px solid transparent',
                background: 'transparent',
                padding: '6px 8px',
                marginBottom: 14,
              }}
              value={titleDraft}
              onChange={(e) => setTitleDraft(e.target.value)}
              onBlur={() => {
                if (titleDraft.trim() && titleDraft !== item.title) {
                  updateWorkItem(item.id, { title: titleDraft.trim() });
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
              }}
            />

            {/* Alertas N0 de Conflito / Sobrecarga (F4) */}
            {item.conflicts && item.conflicts.length > 0 && (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                  marginBottom: 14,
                }}
              >
                {item.conflicts.map((cf, idx) => {
                  const isCrit = cf.severity === 'critical';
                  return (
                    <div
                      key={`${cf.kind}-${idx}`}
                      style={{
                        padding: '8px 12px',
                        borderRadius: 8,
                        background: isCrit ? '#FEE2E2' : '#FEF3C7',
                        border: `1px solid ${isCrit ? '#FECACA' : '#FDE68A'}`,
                        color: isCrit ? '#991B1B' : '#92400E',
                        fontSize: 12,
                        fontWeight: 700,
                        display: 'flex',
                        alignItems: 'center',
                        gap: 7,
                      }}
                    >
                      <AlertTriangle size={14} style={{ flexShrink: 0 }} />
                      <span>{cf.message}</span>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Painel Planner IA + Definition of Done (F2) */}
            {planResult && (
              <div
                className="pm-card"
                style={{
                  marginBottom: 20,
                  border: '1.5px solid #6467C1',
                  background: '#FAFBFD',
                  overflow: 'hidden',
                }}
              >
                <div
                  style={{
                    padding: '10px 14px',
                    background: '#EEF0FA',
                    borderBottom: '1px solid #D8DCF2',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                    <Sparkles size={15} color="#3A4183" />
                    <strong style={{ fontSize: 13, color: '#051235' }}>
                      Planner IA · Especificação &amp; Definition of Done
                    </strong>
                    {planResult.model && (
                      <span
                        style={{
                          fontSize: 10,
                          fontWeight: 700,
                          padding: '1px 7px',
                          borderRadius: 999,
                          background: '#FFFFFF',
                          color: '#3A4183',
                          border: '1px solid #D8DCF2',
                        }}
                      >
                        {planResult.model} · {planResult.latency_ms ?? 0} ms
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    className="pm-btn pm-btn-sm"
                    onClick={() => setPlanResult(null)}
                  >
                    Descartar
                  </button>
                </div>

                <div
                  style={{
                    padding: '14px 16px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 14,
                  }}
                >
                  {/* Especificação Refinada */}
                  <div>
                    <div
                      style={{
                        fontSize: 11,
                        fontWeight: 800,
                        textTransform: 'uppercase',
                        letterSpacing: 0.5,
                        color: '#3A4183',
                        marginBottom: 6,
                      }}
                    >
                      Especificação Refinada
                    </div>
                    <div
                      style={{
                        padding: '10px 12px',
                        borderRadius: 8,
                        background: '#FFFFFF',
                        border: '1px solid var(--border)',
                      }}
                    >
                      <MarkdownView
                        content={planResult.refined_description}
                        onClickTicketCode={(code) => openTicketDrawer(code)}
                      />
                    </div>
                  </div>

                  {/* Checklist Definition of Done */}
                  {planResult.acceptance_criteria &&
                    planResult.acceptance_criteria.length > 0 && (
                      <div>
                        <div
                          style={{
                            fontSize: 11,
                            fontWeight: 800,
                            textTransform: 'uppercase',
                            letterSpacing: 0.5,
                            color: '#15803D',
                            marginBottom: 6,
                          }}
                        >
                          Checklist Definition of Done (
                          {planResult.acceptance_criteria.length})
                        </div>
                        <ul
                          style={{
                            margin: 0,
                            padding: '8px 12px 8px 26px',
                            borderRadius: 8,
                            background: '#FFFFFF',
                            border: '1px solid var(--border)',
                            fontSize: 12.5,
                          }}
                        >
                          {planResult.acceptance_criteria.map((ac, i) => (
                            <li key={i} style={{ marginBottom: 4 }}>
                              {ac}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                  {/* Recursos Tocados (Touches para Detector F4) */}
                  {planResult.suggested_touches &&
                    planResult.suggested_touches.length > 0 && (
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          flexWrap: 'wrap',
                          gap: 6,
                        }}
                      >
                        <span
                          style={{
                            fontSize: 11,
                            fontWeight: 700,
                            color: 'var(--muted)',
                          }}
                        >
                          Recursos tocados (N0):
                        </span>
                        {planResult.suggested_touches.map((tc) => (
                          <code key={tc} className="pm-inline-code">
                            {tc}
                          </code>
                        ))}
                      </div>
                    )}

                  {/* Perguntas de Esclarecimento */}
                  {planResult.clarifying_questions &&
                    planResult.clarifying_questions.length > 0 && (
                      <div
                        style={{
                          padding: '8px 12px',
                          borderRadius: 8,
                          background: '#FEF3C7',
                          border: '1px solid #FDE68A',
                          color: '#92400E',
                          fontSize: 12,
                        }}
                      >
                        <div
                          style={{
                            fontWeight: 700,
                            display: 'flex',
                            alignItems: 'center',
                            gap: 5,
                            marginBottom: 4,
                          }}
                        >
                          <HelpCircle size={13} />
                          <span>Perguntas de Esclarecimento</span>
                        </div>
                        <ul style={{ margin: 0, paddingLeft: 18 }}>
                          {planResult.clarifying_questions.map((cq, i) => (
                            <li key={i}>{cq}</li>
                          ))}
                        </ul>
                      </div>
                    )}

                  {/* Subtarefas Sugeridas com Checkboxes */}
                  {planResult.suggested_subtasks &&
                    planResult.suggested_subtasks.length > 0 && (
                      <div>
                        <div
                          style={{
                            fontSize: 11,
                            fontWeight: 800,
                            textTransform: 'uppercase',
                            letterSpacing: 0.5,
                            color: '#051235',
                            marginBottom: 6,
                          }}
                        >
                          Subtarefas Sugeridas (selecione quais criar)
                        </div>
                        <div
                          style={{
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 6,
                          }}
                        >
                          {planResult.suggested_subtasks.map((st, idx) => {
                            const isChecked = selectedPlanSubs[idx] ?? true;
                            return (
                              <label
                                key={`${st.title}-${idx}`}
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'space-between',
                                  gap: 10,
                                  padding: '8px 10px',
                                  borderRadius: 8,
                                  background: '#FFFFFF',
                                  border: isChecked
                                    ? '1px solid #6467C1'
                                    : '1px solid var(--border)',
                                  cursor: 'pointer',
                                  fontSize: 12.5,
                                }}
                              >
                                <span
                                  style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 8,
                                    minWidth: 0,
                                  }}
                                >
                                  <input
                                    type="checkbox"
                                    checked={isChecked}
                                    onChange={() =>
                                      setSelectedPlanSubs((prev) => ({
                                        ...prev,
                                        [idx]: !(prev[idx] ?? true),
                                      }))
                                    }
                                  />
                                  <span style={{ fontWeight: 600 }}>
                                    {st.title}
                                  </span>
                                </span>
                                <span
                                  className="tabular-nums"
                                  style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 6,
                                    fontSize: 11,
                                    color: 'var(--muted)',
                                    flexShrink: 0,
                                  }}
                                >
                                  {st.area && <span>{st.area}</span>}
                                  {typeof st.estimated_hours === 'number' && (
                                    <strong>{st.estimated_hours}h</strong>
                                  )}
                                </span>
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    )}

                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'flex-end',
                      gap: 8,
                      paddingTop: 4,
                    }}
                  >
                    <button
                      type="button"
                      className="pm-btn pm-btn-primary"
                      disabled={plannerApplying}
                      onClick={handleApplyCardPlan}
                    >
                      <CheckCircle2 size={14} />
                      <span>
                        {plannerApplying
                          ? 'Aplicando...'
                          : `Aplicar Escopo & Criar Subtarefas (${
                              (planResult.suggested_subtasks || []).filter(
                                (_, idx) => selectedPlanSubs[idx] ?? true
                              ).length
                            })`}
                      </span>
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Editor Markdown / Rich-Text Fluido */}
            <div
              className="pm-card"
              style={{ marginBottom: 20, overflow: 'hidden' }}
            >
              <div
                style={{
                  padding: '8px 12px',
                  background: 'var(--surface-2)',
                  borderBottom: '1px solid var(--border-subtle)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: 8,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  <button
                    type="button"
                    className="pm-btn pm-btn-sm"
                    onClick={() => insertMarkdownSnippet('## ', '')}
                    title="Título H2"
                  >
                    <Heading2 size={13} />
                  </button>
                  <button
                    type="button"
                    className="pm-btn pm-btn-sm"
                    onClick={() => insertMarkdownSnippet('**', '**')}
                    title="Negrito"
                  >
                    <Bold size={13} />
                  </button>
                  <button
                    type="button"
                    className="pm-btn pm-btn-sm"
                    onClick={() => insertMarkdownSnippet('*', '*')}
                    title="Itálico"
                  >
                    <Italic size={13} />
                  </button>
                  <button
                    type="button"
                    className="pm-btn pm-btn-sm"
                    onClick={() => insertMarkdownSnippet('`', '`')}
                    title="Código Inline"
                  >
                    <Code size={13} />
                  </button>
                  <button
                    type="button"
                    className="pm-btn pm-btn-sm"
                    onClick={() => insertMarkdownSnippet('\n- [ ] ', '')}
                    title="Checklist"
                  >
                    <CheckSquare size={13} />
                  </button>
                  <button
                    type="button"
                    className="pm-btn pm-btn-sm"
                    onClick={() => insertMarkdownSnippet('\n> ', '')}
                    title="Bloco de Destaque"
                  >
                    <Quote size={13} />
                  </button>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <div className="pm-mode-switcher" style={{ padding: 2 }}>
                    {(
                      [
                        { id: 'write', label: 'Escrever' },
                        { id: 'split', label: 'Lado a Lado' },
                        { id: 'preview', label: 'Leitura' },
                      ] as const
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        className={`pm-mode-tab ${editorMode === m.id ? 'active' : ''}`}
                        style={{ padding: '3px 8px', fontSize: 11 }}
                        onClick={() => {
                          setEditorMode(m.id);
                          if (m.id === 'write' || m.id === 'split') {
                            setTimeout(() => descRef.current?.focus(), 20);
                          }
                        }}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                  {descDraft !== item.description && (
                    <button
                      type="button"
                      className="pm-btn pm-btn-primary pm-btn-sm"
                      onClick={handleSaveDescription}
                    >
                      Salvar
                    </button>
                  )}
                </div>
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns:
                    editorMode === 'split' ? '1fr 1fr' : '1fr',
                  minHeight: 165,
                }}
              >
                {(editorMode === 'write' || editorMode === 'split') && (
                  <textarea
                    ref={descRef}
                    rows={7}
                    className="pm-textarea"
                    style={{
                      border: 'none',
                      borderRight:
                        editorMode === 'split'
                          ? '1px solid var(--border-subtle)'
                          : 'none',
                      borderRadius: 0,
                      resize: 'vertical',
                    }}
                    value={descDraft}
                    onChange={(e) => setDescDraft(e.target.value)}
                    onBlur={handleSaveDescription}
                    placeholder="Escreva em Markdown (## Escopo, - [ ] Critérios de aceite)..."
                  />
                )}
                {(editorMode === 'preview' || editorMode === 'split') && (
                  <div style={{ padding: '12px 14px' }}>
                    <MarkdownView
                      content={descDraft}
                      onClickTicketCode={(code) => openTicketDrawer(code)}
                    />
                  </div>
                )}
              </div>
            </div>

            {/* Subtarefas / Tickets Filhos */}
            {item.level < 2 && (
              <div className="pm-card" style={{ marginBottom: 20 }}>
                <div className="pm-card-hd">
                  <span>Subtarefas / Itens Filhos ({subtasks.length})</span>
                  <span className="pm-rollup-badge" style={{ fontSize: 11 }}>
                    Roll-up: {formatHours(item.allocated_hours)}
                  </span>
                </div>
                <div className="pm-card-bd">
                  {subtasks.length > 0 && (
                    <div
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 6,
                        marginBottom: 12,
                      }}
                    >
                      {subtasks.map((sub) => (
                        <div
                          key={sub.id}
                          style={{
                            flexShrink: 0,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 10,
                            padding: '7px 10px',
                            borderRadius: 8,
                            background: 'var(--surface-2)',
                            border: '1px solid var(--border-subtle)',
                          }}
                        >
                          <div
                            onClick={() => openTicketDrawer(sub.id)}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 8,
                              cursor: 'pointer',
                            }}
                          >
                            <span>{getTypeBadge(sub.item_type).icon}</span>
                            <strong style={{ color: 'var(--accent-link)' }}>
                              {sub.code}
                            </strong>
                            <span
                              style={{
                                textDecoration:
                                  sub.status === 'DONE'
                                    ? 'line-through'
                                    : 'none',
                              }}
                            >
                              {sub.title}
                            </span>
                          </div>
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 8,
                            }}
                          >
                            <span
                              className="tabular-nums"
                              style={{ fontSize: 11.5, color: 'var(--muted)' }}
                            >
                              {formatHours(sub.allocated_hours)}
                            </span>
                            <select
                              className="pm-status-pill-select"
                              style={{ fontSize: 10.5, padding: '2px 6px' }}
                              value={sub.status}
                              onChange={(e) =>
                                requestStatusTransition(sub, e.target.value)
                              }
                            >
                              {statuses.map((st) => (
                                <option key={st.key} value={st.key}>
                                  {st.label}
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  <form
                    onSubmit={handleAddSubtask}
                    style={{ display: 'flex', gap: 8 }}
                  >
                    <input
                      className="pm-input"
                      placeholder={`+ Adicionar ${item.level === 0 ? 'Task filha' : 'Sub-task'} rapidamente...`}
                      value={newSubTitle}
                      onChange={(e) => setNewSubTitle(e.target.value)}
                    />
                    <button type="submit" className="pm-btn pm-btn-primary">
                      <Plus size={14} /> Criar
                    </button>
                  </form>
                </div>
              </div>
            )}

            {/* Bloco de Anexos (v4.2 · Upload até 10 MB, Download & Exclusão) */}
            <div className="pm-card" style={{ padding: 14, marginBottom: 18 }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  marginBottom: 10,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                  <Paperclip size={15} color="#6467C1" />
                  <span style={{ fontSize: 13, fontWeight: 700 }}>
                    Anexos ({attachments.length})
                  </span>
                </div>
                <div>
                  <input
                    ref={attInputRef}
                    type="file"
                    multiple
                    style={{ display: 'none' }}
                    onChange={async (e) => {
                      const files = Array.from(e.target.files || []);
                      if (files.length === 0) return;
                      if (isOfflineFallback) {
                        pushToast('Anexos disponíveis com o backend conectado.', 'warning');
                        return;
                      }
                      setUploadingAtt(true);
                      try {
                        for (const f of files) {
                          const created = await api.uploadAttachment(item.id, f);
                          setAttachments((prev) => [created, ...prev]);
                        }
                        pushToast(`${files.length} anexo(s) salvo(s)!`, 'success');
                      } catch (err) {
                        pushToast(
                          err instanceof Error ? err.message : 'Erro ao anexar arquivo',
                          'error'
                        );
                      } finally {
                        setUploadingAtt(false);
                        if (attInputRef.current) attInputRef.current.value = '';
                      }
                    }}
                  />
                  <button
                    type="button"
                    disabled={uploadingAtt}
                    className="pm-btn pm-btn-sm"
                    onClick={() => attInputRef.current?.click()}
                  >
                    <Upload size={13} />
                    <span>{uploadingAtt ? 'Enviando...' : 'Anexar arquivo'}</span>
                  </button>
                </div>
              </div>

              {attachments.length === 0 ? (
                <div
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={async (e) => {
                    e.preventDefault();
                    const files = Array.from(e.dataTransfer.files || []);
                    if (files.length === 0 || isOfflineFallback) return;
                    setUploadingAtt(true);
                    try {
                      for (const f of files) {
                        const created = await api.uploadAttachment(item.id, f);
                        setAttachments((prev) => [created, ...prev]);
                      }
                      pushToast(`${files.length} anexo(s) salvo(s)!`, 'success');
                    } catch (err) {
                      pushToast(
                        err instanceof Error ? err.message : 'Erro ao anexar arquivo',
                        'error'
                      );
                    } finally {
                      setUploadingAtt(false);
                    }
                  }}
                  style={{
                    padding: '12px 14px',
                    borderRadius: 9,
                    border: '1.5px dashed var(--border)',
                    background: 'var(--bg-deep)',
                    color: 'var(--muted)',
                    fontSize: 12,
                    textAlign: 'center',
                    cursor: 'pointer',
                  }}
                  onClick={() => attInputRef.current?.click()}
                >
                  Arraste arquivos aqui ou clique em <strong>Anexar arquivo</strong> (até 10 MB por arquivo).
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {attachments.map((att) => (
                    <div
                      key={att.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        padding: '7px 10px',
                        borderRadius: 8,
                        border: '1px solid var(--border)',
                        background: 'var(--bg-deep)',
                      }}
                    >
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div
                          style={{
                            fontSize: 12.5,
                            fontWeight: 600,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                          title={att.filename}
                        >
                          {att.filename}
                        </div>
                        <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                          {(att.size_bytes / 1024).toFixed(1)} KB · {att.uploaded_by_name || 'Usuário'}
                        </div>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                        <a
                          href={api.getAttachmentDownloadUrl(att.id)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="pm-btn pm-btn-icon pm-btn-xs"
                          title="Baixar anexo"
                        >
                          <Download size={13} />
                        </a>
                        <button
                          type="button"
                          className="pm-btn pm-btn-icon pm-btn-xs"
                          style={{ color: '#DC4C4C' }}
                          title="Remover anexo"
                          onClick={async () => {
                            try {
                              await api.deleteAttachment(att.id);
                              setAttachments((prev) =>
                                prev.filter((x) => x.id !== att.id)
                              );
                              pushToast('Anexo removido.', 'info');
                            } catch (err) {
                              pushToast(
                                err instanceof Error ? err.message : 'Erro ao remover anexo',
                                'error'
                              );
                            }
                          }}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Bloco Colapsável F5: Automação Dev / Webhook PR & Agent Run */}
            <details
              className="pm-card"
              style={{ marginBottom: 20, overflow: 'hidden' }}
            >
              <summary
                style={{
                  padding: '11px 14px',
                  background: '#F0F3F9',
                  color: '#051235',
                  fontWeight: 700,
                  fontSize: 12.5,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  listStyle: 'none',
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                  <Bot size={15} color="#6467C1" />
                  <span>Automação Dev / Webhook PR &amp; Agent Run</span>
                </span>
                <span
                  style={{
                    fontSize: 10.5,
                    fontWeight: 700,
                    padding: '2px 8px',
                    borderRadius: 999,
                    background: '#EEF0FA',
                    color: '#3A4183',
                    border: '1px solid #D8DCF2',
                  }}
                >
                  Webhook Ao Vivo
                </span>
              </summary>

              <div
                style={{
                  padding: '12px 14px',
                  borderTop: '1px solid var(--border-subtle)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                  Dispare eventos reais para{' '}
                  <code className="pm-inline-code">POST /api/webhooks/agent-run</code>{' '}
                  atualizando status, registrando telemetria no Ledger e gerando
                  rascunho de horas no <strong>PermaTrack</strong>.
                </div>

                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    gap: 8,
                  }}
                >
                  <button
                    type="button"
                    className="pm-btn pm-btn-sm"
                    style={{
                      background: '#FFEDD5',
                      color: '#9A3412',
                      borderColor: '#FED7AA',
                    }}
                    disabled={simulatingEvent !== null}
                    onClick={() => handleSimulateAgentRun('pr_opened')}
                  >
                    <GitPullRequest size={13} />
                    <span>
                      {simulatingEvent === 'pr_opened'
                        ? 'Simulando...'
                        : 'Simular PR Aberta'}
                    </span>
                  </button>

                  <button
                    type="button"
                    className="pm-btn pm-btn-sm"
                    style={{
                      background: '#DCFCE7',
                      color: '#15803D',
                      borderColor: '#BBF7D0',
                    }}
                    disabled={simulatingEvent !== null}
                    onClick={() => handleSimulateAgentRun('pr_merged')}
                  >
                    <GitMerge size={13} />
                    <span>
                      {simulatingEvent === 'pr_merged'
                        ? 'Simulando...'
                        : 'Simular PR Mergeada + PermaTrack'}
                    </span>
                  </button>

                  <button
                    type="button"
                    className="pm-btn pm-btn-sm"
                    style={{
                      background: '#FEE2E2',
                      color: '#991B1B',
                      borderColor: '#FECACA',
                    }}
                    disabled={simulatingEvent !== null}
                    onClick={() => handleSimulateAgentRun('agent_failed')}
                  >
                    <XCircle size={13} />
                    <span>
                      {simulatingEvent === 'agent_failed'
                        ? 'Simulando...'
                        : 'Simular Falha de Agente'}
                    </span>
                  </button>
                </div>
              </div>
            </details>

            {/* Abas Comentários & Histórico (Ledger) */}
            <div>
              <div
                style={{
                  display: 'flex',
                  gap: 8,
                  marginBottom: 12,
                  borderBottom: '1px solid var(--border)',
                  paddingBottom: 8,
                }}
              >
                <button
                  type="button"
                  className={`pm-btn pm-btn-sm ${activeBottomTab === 'comments' ? 'pm-btn-primary' : ''}`}
                  onClick={() => setActiveBottomTab('comments')}
                >
                  <MessageSquare size={13} /> Comentários / Follow-up ({comments.length})
                </button>
                <button
                  type="button"
                  className={`pm-btn pm-btn-sm ${activeBottomTab === 'ledger' ? 'pm-btn-primary' : ''}`}
                  onClick={() => setActiveBottomTab('ledger')}
                >
                  <History size={13} /> Histórico Auditável Ledger ({ledger.length})
                </button>
              </div>

              {activeBottomTab === 'comments' ? (
                <div>
                  <form
                    onSubmit={handlePostComment}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                      marginBottom: 14,
                    }}
                  >
                    <textarea
                      rows={3}
                      className="pm-textarea"
                      placeholder="Escreva um follow-up técnico ou registro de decisão (suporta Markdown)..."
                      value={commentBody}
                      onChange={(e) => setCommentBody(e.target.value)}
                    />
                    <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                      <button type="submit" className="pm-btn pm-btn-primary pm-btn-sm">
                        <Send size={13} /> Publicar Comentário
                      </button>
                    </div>
                  </form>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    {comments.map((cm) => (
                      <div
                        key={cm.id}
                        className="pm-card"
                        style={{ padding: '10px 14px' }}
                      >
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            marginBottom: 6,
                            fontSize: 12,
                          }}
                        >
                          <span
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 6,
                              fontWeight: 700,
                            }}
                          >
                            <span
                              className="pm-avatar"
                              style={{
                                width: 22,
                                height: 22,
                                fontSize: 9.5,
                                background: getAvatarColor(cm.author_initials),
                              }}
                            >
                              {cm.author_initials}
                            </span>
                            {cm.author_name}
                          </span>
                          <span
                            className="tabular-nums"
                            style={{ color: 'var(--muted)', fontSize: 11 }}
                          >
                            {formatDateTime(cm.created_at)}
                          </span>
                        </div>
                        <MarkdownView
                          content={cm.body}
                          onClickTicketCode={(code) => openTicketDrawer(code)}
                        />
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {ledger.length === 0 ? (
                    <div style={{ color: 'var(--muted)', fontSize: 12.5 }}>
                      Sem eventos adicionais registrados no Ledger.
                    </div>
                  ) : (
                    ledger.map((ev) => (
                      <div
                        key={ev.id}
                        style={{
                          flexShrink: 0,
                          padding: '8px 12px',
                          borderRadius: 7,
                          background: 'var(--surface-2)',
                          border: '1px solid var(--border-subtle)',
                          fontSize: 12,
                        }}
                      >
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            marginBottom: 3,
                          }}
                        >
                          <strong>
                            {ev.actor_name} · <code>{ev.event_type}</code>
                          </strong>
                          <span
                            className="tabular-nums"
                            style={{ color: 'var(--muted)', fontSize: 11 }}
                          >
                            {formatDateTime(ev.created_at)}
                          </span>
                        </div>
                        {ev.field_name && (
                          <div>
                            Campo <strong>{ev.field_name}</strong>:{' '}
                            <span style={{ color: 'var(--muted)' }}>
                              {ev.old_value || '∅'}
                            </span>{' '}
                            →{' '}
                            <strong style={{ color: 'var(--accent-link)' }}>
                              {ev.new_value}
                            </strong>
                          </div>
                        )}
                        {ev.note && (
                          <div style={{ color: 'var(--brand-bronze)', marginTop: 3 }}>
                            Nota: {ev.note}
                          </div>
                        )}
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
          </div>

          {/* LATERAL DIREITA: TICKET STUDIO */}
          <div className="pm-drawer-studio">
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 6,
                flexWrap: 'wrap',
                marginBottom: 12,
              }}
            >
              <span
                style={{
                  fontSize: 11.5,
                  fontWeight: 800,
                  textTransform: 'uppercase',
                  letterSpacing: 0.7,
                  color: 'var(--accent-link)',
                }}
              >
                Ticket Studio
              </span>
              {canCustomizeSpace && (
                <div style={{ display: 'inline-flex', gap: 5 }}>
                  <button
                    type="button"
                    className="pm-btn pm-btn-sm"
                    style={{ padding: '0 8px' }}
                    onClick={() => setPrioritiesModalOpen(true)}
                    title="Gerenciar Prioridades deste Espaço"
                  >
                    <Flag size={11} /> Prioridades
                  </button>
                  <button
                    type="button"
                    className="pm-btn pm-btn-sm pm-btn-sage-ghost"
                    style={{ padding: '0 8px' }}
                    onClick={() => setNewFieldModalOpen(true)}
                  >
                    <Plus size={12} /> Novo Campo
                  </button>
                </div>
              )}
            </div>

            {/* Campos Nativos */}
            <div className="pm-studio-field">
              <div className="pm-studio-label">
                <span>Status &amp; SLA</span>
                <span style={{ color: slaMeta.color }}>{slaMeta.label}</span>
              </div>
              <select
                className="pm-select"
                value={item.status}
                onChange={(e) => requestStatusTransition(item, e.target.value)}
              >
                {statuses.map((st) => (
                  <option key={st.key} value={st.key}>
                    {st.label} ({st.sla_behavior})
                  </option>
                ))}
              </select>
            </div>

            <div className="pm-studio-field">
              <div className="pm-studio-label">Responsável &amp; Área</div>
              <select
                className="pm-select"
                style={{ marginBottom: 6 }}
                value={item.assignee_id}
                onChange={(e) =>
                  updateWorkItem(item.id, { assignee_id: e.target.value })
                }
              >
                {usersDirectory.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.initials} · {u.name}
                  </option>
                ))}
              </select>
              <input
                list="permaneo-areas-list"
                className="pm-input"
                defaultValue={item.area}
                onBlur={(e) => {
                  if (e.target.value && e.target.value !== item.area) {
                    updateWorkItem(item.id, { area: e.target.value });
                  }
                }}
              />
            </div>

            <div className="pm-studio-field">
              <div className="pm-studio-label">Tipo &amp; Prioridade</div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                <select
                  className="pm-select"
                  value={item.item_type}
                  onChange={(e) =>
                    updateWorkItem(item.id, {
                      item_type: e.target.value as ItemType,
                    })
                  }
                >
                  <option value="Epic">⚡ Epic</option>
                  <option value="Task">▪ Task</option>
                  <option value="Story">◈ Story</option>
                  <option value="Bug">● Bug</option>
                  <option value="Sub-task">↳ Sub-task</option>
                </select>
                <select
                  className="pm-select"
                  value={item.priority}
                  onChange={(e) =>
                    updateWorkItem(item.id, {
                      priority: e.target.value as Priority,
                    })
                  }
                >
                  {!hasCurrentPrio && item.priority && (
                    <option value={item.priority}>
                      {currentPrioMeta.symbol} {currentPrioMeta.label}
                    </option>
                  )}
                  {priorities.map((p) => {
                    const m = getPriorityMeta(p.key, priorities);
                    return (
                      <option key={p.key} value={p.key}>
                        {m.symbol} {p.label}
                      </option>
                    );
                  })}
                </select>
              </div>
            </div>

            <div className="pm-studio-field">
              <div className="pm-studio-label">Ticket Pai / Épico</div>
              <select
                className="pm-select"
                value={item.parent_id || ''}
                onChange={(e) =>
                  updateWorkItem(item.id, {
                    parent_id: e.target.value || null,
                  })
                }
              >
                <option value="">(Raiz / Sem Pai)</option>
                {candidateParents.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.code} — {p.title.slice(0, 32)}
                  </option>
                ))}
              </select>
            </div>

            <div className="pm-studio-field">
              <div className="pm-studio-label">Cronograma (Início → Entrega)</div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                <input
                  type="date"
                  className="pm-input tabular-nums"
                  value={(item.start_date || '').slice(0, 10)}
                  onChange={(e) =>
                    updateWorkItem(item.id, { start_date: e.target.value })
                  }
                />
                <input
                  type="date"
                  className="pm-input tabular-nums"
                  value={(item.due_date || '').slice(0, 10)}
                  onChange={(e) =>
                    updateWorkItem(item.id, { due_date: e.target.value })
                  }
                />
              </div>
            </div>

            <div className="pm-studio-field">
              <div className="pm-studio-label">
                <span>Horas (Estimadas vs Alocadas)</span>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                <div>
                  <div style={{ fontSize: 10, color: 'var(--muted)' }}>
                    Estimadas (h)
                  </div>
                  <input
                    type="number"
                    step="0.5"
                    className="pm-input tabular-nums"
                    defaultValue={item.estimated_hours}
                    onBlur={(e) =>
                      updateWorkItem(item.id, {
                        estimated_hours: Number(e.target.value || 0),
                      })
                    }
                  />
                </div>
                <div>
                  <div style={{ fontSize: 10, color: 'var(--muted)' }}>
                    {item.children.length > 0 ? 'Roll-up Filhos' : 'Diretas (h)'}
                  </div>
                  {item.children.length > 0 ? (
                    <div
                      className="pm-rollup-badge"
                      style={{ marginTop: 4, width: '100%', justifyContent: 'center' }}
                    >
                      ∑ {formatHours(item.allocated_hours)}
                    </div>
                  ) : (
                    <input
                      type="number"
                      step="0.5"
                      className="pm-input tabular-nums"
                      defaultValue={item.direct_hours}
                      onBlur={(e) =>
                        updateWorkItem(item.id, {
                          direct_hours: Number(e.target.value || 0),
                        })
                      }
                    />
                  )}
                </div>
              </div>
            </div>

            <div className="pm-studio-field">
              <div className="pm-studio-label">
                <span>Telemetria SLA (N0) &amp; Dependências</span>
                <span className="tabular-nums">Meta {item.sla_target_hours}h</span>
              </div>
              <div
                className="tabular-nums"
                style={{
                  fontSize: 11.5,
                  color: 'var(--muted)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  marginBottom: 6,
                }}
              >
                <span>Ativo útil: {item.active_business_mins}m</span>
                <span>Pausado: {item.blocked_business_mins}m</span>
              </div>
              {item.blocked_reason && (
                <div
                  style={{
                    fontSize: 11.5,
                    color: '#B91C1C',
                    marginBottom: 6,
                  }}
                >
                  ⏸ Motivo: {item.blocked_reason}
                </div>
              )}
              <select
                className="pm-select"
                value=""
                onChange={(e) => {
                  const depId = e.target.value;
                  if (!depId) return;
                  const exists = (item.dependencies || []).includes(depId);
                  const next = exists
                    ? item.dependencies.filter((d) => d !== depId)
                    : [...(item.dependencies || []), depId];
                  updateWorkItem(item.id, { dependencies: next });
                }}
              >
                <option value="">
                  + Vincular / Remover Dependência ({(item.dependencies || []).length})
                </option>
                {flatItems
                  .filter((x) => x.id !== item.id)
                  .map((x) => {
                    const linked = (item.dependencies || []).includes(x.id);
                    return (
                      <option key={x.id} value={x.id}>
                        {linked ? '✓ ' : ''}
                        {x.code} — {x.title.slice(0, 28)}
                      </option>
                    );
                  })}
              </select>
            </div>

            {customFields.some((f) => f.show_in_ticket !== false) && (
              <div
                style={{
                  marginTop: 14,
                  marginBottom: 8,
                  fontSize: 10.5,
                  fontWeight: 800,
                  textTransform: 'uppercase',
                  letterSpacing: 0.6,
                  color: 'var(--muted)',
                }}
              >
                Campos Customizados {canCustomizeSpace ? '(Arraste p/ Reordenar)' : ''}
              </div>
            )}

            {customFields
              .filter((f) => f.show_in_ticket !== false)
              .map((cf) => (
                <ReorderableCustomFieldItem
                  key={cf.id}
                  field={cf}
                  value={item.custom_values?.[cf.field_key]}
                  canCustomizeSpace={canCustomizeSpace}
                  onReorder={handleReorderStudioFields}
                  onDelete={(fieldId) => {
                    if (activeSpaceKey) {
                      deleteCustomField(activeSpaceKey, fieldId);
                    }
                  }}
                  onSaveValue={(val) =>
                    updateWorkItem(item.id, {
                      custom_values: {
                        ...(item.custom_values || {}),
                        [cf.field_key]: val,
                      },
                    })
                  }
                />
              ))}
          </div>
        </div>
      </aside>
    </div>
  );
};
