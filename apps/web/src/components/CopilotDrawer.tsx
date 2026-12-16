import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  CheckSquare,
  HelpCircle,
  Loader2,
  Send,
  Sparkles,
  Square,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import { api, ApiError } from '../api/client';
import { useAppStore } from '../store/useAppStore';
import type {
  AiPlanEpicResponse,
  AiPlannedTask,
  Priority,
  ProposedAction,
} from '../types/contract';
import { addDaysYmd, getPriorityMeta, getTodayBrtYmd } from '../utils/format';
import { MarkdownView } from '../utils/markdown';

type CopilotTab = 'chat' | 'epic_planner';

interface EditablePlannedTask extends AiPlannedTask {
  _localId: string;
  _included: boolean;
}

interface ChatTurn {
  id: string;
  role: 'user' | 'bot';
  content: string;
  citedCodes?: string[];
  proposedActions?: ProposedAction[];
  questions?: string[];
  appliedCount?: number;
  appliedCodes?: string[];
  meta?: string;
}

const QUICK_PROMPTS = [
  'Crie o épico Campanha XPTO com 3 tarefas para Marketing, Dados & IA e Comercial',
  'Quais épicos ou tickets estão bloqueados ou com risco de SLA?',
  'Resuma a alocação de horas por pessoa e gargalos atuais.',
  'Quais entregas vencem nos próximos 7 dias?',
];

const ACTION_TYPE_LABELS: Record<string, string> = {
  create_item: 'Criar Card',
  move_status: 'Mover Status',
  assign_user: 'Atribuir Responsável',
};

export const CopilotDrawer: React.FC = () => {
  const isCopilotOpen = useAppStore((s) => s.isCopilotOpen);
  const setCopilotOpen = useAppStore((s) => s.setCopilotOpen);
  const isAiEpicModalOpen = useAppStore((s) => s.isAiEpicModalOpen);
  const setAiEpicModalOpen = useAppStore((s) => s.setAiEpicModalOpen);
  const activeSpaceKey = useAppStore((s) => s.activeSpaceKey);
  const isOfflineFallback = useAppStore((s) => s.isOfflineFallback);
  const flatItems = useAppStore((s) => s.flatItems);
  const priorities = useAppStore((s) => s.schema.priorities);
  const statuses = useAppStore((s) => s.schema.statuses);
  const usersDirectory = useAppStore((s) => s.usersDirectory);
  const currentUser = useAppStore((s) => s.currentUser);
  const createWorkItem = useAppStore((s) => s.createWorkItem);
  const openTicketDrawer = useAppStore((s) => s.openTicketDrawer);
  const loadSpaceData = useAppStore((s) => s.loadSpaceData);
  const setFinOpsStatus = useAppStore((s) => s.setFinOpsStatus);
  const loadFinOpsStatus = useAppStore((s) => s.loadFinOpsStatus);
  const pushToast = useAppStore((s) => s.pushToast);

  const [activeTab, setActiveTab] = useState<CopilotTab>('chat');

  // Estado da aba Planejar Épico (unificada)
  const [epicTitle, setEpicTitle] = useState('');
  const [epicObjective, setEpicObjective] = useState('');
  const [epicGenerating, setEpicGenerating] = useState(false);
  const [epicCreating, setEpicCreating] = useState(false);
  const [epicError, setEpicError] = useState<string | null>(null);
  const [plannedEpic, setPlannedEpic] =
    useState<AiPlanEpicResponse['epic'] | null>(null);
  const [plannedTasks, setPlannedTasks] = useState<EditablePlannedTask[]>([]);

  useEffect(() => {
    if (isAiEpicModalOpen) {
      setCopilotOpen(true);
      setActiveTab('epic_planner');
      setAiEpicModalOpen(false);
    }
  }, [isAiEpicModalOpen, setCopilotOpen, setAiEpicModalOpen]);

  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(false);
  const [applyingTurnId, setApplyingTurnId] = useState<string | null>(null);
  const [selectedActionsByTurn, setSelectedActionsByTurn] = useState<
    Record<string, Record<string, boolean>>
  >({});

  const [turns, setTurns] = useState<ChatTurn[]>([
    {
      id: 'welcome',
      role: 'bot',
      content:
        'Olá! Sou o **Copiloto Agêntico Permaneo** (`Faithfulness N0` + `ACTIONS:`). Posso analisar SLAs, impedimentos `BLOCKED`, carga de horas e **propor a criação/movimentação de épicos e tarefas com sua aprovação humana**.',
      meta: 'IAOps Auditado · Confirmação Humana Obrigatória',
    },
  ]);

  if (!isCopilotOpen) return null;

  const resolveEpicAssigneeId = (task: AiPlannedTask): string => {
    if (
      task.suggested_assignee_id &&
      usersDirectory.some((u) => u.id === task.suggested_assignee_id)
    ) {
      return task.suggested_assignee_id;
    }
    if (task.suggested_assignee_name) {
      const needle = task.suggested_assignee_name.toLowerCase();
      const found = usersDirectory.find(
        (u) =>
          u.name.toLowerCase().includes(needle) ||
          u.email.toLowerCase().includes(needle)
      );
      if (found) return found.id;
    }
    return currentUser.id || usersDirectory[0]?.id || '';
  };

  const handleGenerateEpicPlan = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!epicTitle.trim() || !epicObjective.trim()) {
      setEpicError('Preencha o título do Épico e o objetivo/PRD.');
      return;
    }
    setEpicGenerating(true);
    setEpicError(null);
    try {
      const res = await api.planEpicWithAi(activeSpaceKey || 'PDTI', {
        title: epicTitle.trim(),
        objective: epicObjective.trim(),
      });
      setPlannedEpic({
        title: res.epic?.title || epicTitle.trim(),
        description: res.epic?.description || epicObjective.trim(),
        priority: res.epic?.priority || 'high',
        estimated_hours: res.epic?.estimated_hours,
        area: res.epic?.area || currentUser.area || 'Dados & IA',
        start_date: res.epic?.start_date,
        due_date: res.epic?.due_date,
      });
      const tasks = Array.isArray(res.tasks) ? res.tasks : [];
      setPlannedTasks(
        tasks.map((t, idx) => ({
          ...t,
          _localId: `ai-epic-task-${idx}-${Date.now()}`,
          _included: true,
          estimated_hours: Number(t.estimated_hours ?? 8),
          priority: t.priority || 'medium',
          suggested_assignee_id: resolveEpicAssigneeId(t),
        }))
      );
      void loadFinOpsStatus();
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? `HTTP ${err.status}: ${err.message}`
          : 'Falha ao decompor Épico com IA.';
      setEpicError(msg);
      pushToast(msg, 'error');
    } finally {
      setEpicGenerating(false);
    }
  };

  const handleConfirmCreateEpic = async () => {
    if (!plannedEpic) return;
    const selectedTasks = plannedTasks.filter(
      (t) => t._included && t.title.trim()
    );
    setEpicCreating(true);
    setEpicError(null);
    const today = getTodayBrtYmd();
    const defaultStatus = statuses[0]?.key || 'BACKLOG';
    const totalTaskHours = selectedTasks.reduce(
      (acc, t) => acc + (Number(t.estimated_hours) || 0),
      0
    );
    try {
      const createdEpic = await createWorkItem({
        title: plannedEpic.title.trim(),
        description: plannedEpic.description || epicObjective.trim(),
        item_type: 'Epic',
        status: defaultStatus,
        priority: plannedEpic.priority || 'high',
        assignee_id: currentUser.id,
        area: plannedEpic.area || currentUser.area || 'Dados & IA',
        start_date: plannedEpic.start_date || today,
        due_date: plannedEpic.due_date || addDaysYmd(today, 14),
        estimated_hours:
          Number(plannedEpic.estimated_hours) || totalTaskHours || 16,
      });
      if (!createdEpic) {
        setEpicError('Não foi possível criar o Épico no servidor.');
        return;
      }
      let createdTasksCount = 0;
      for (const task of selectedTasks) {
        const created = await createWorkItem({
          parent_id: createdEpic.id,
          title: task.title.trim(),
          description: task.description || '',
          item_type: task.item_type || 'Task',
          status: defaultStatus,
          priority: task.priority || 'medium',
          assignee_id: task.suggested_assignee_id || currentUser.id,
          area:
            task.area || plannedEpic.area || currentUser.area || 'Dados & IA',
          start_date: task.start_date || plannedEpic.start_date || today,
          due_date:
            task.due_date || plannedEpic.due_date || addDaysYmd(today, 7),
          estimated_hours: Number(task.estimated_hours) || 8,
        });
        if (created) createdTasksCount += 1;
      }
      pushToast(
        `Épico ${createdEpic.code} criado com ${createdTasksCount} tarefa(s)!`,
        'success'
      );
      setEpicTitle('');
      setEpicObjective('');
      setPlannedEpic(null);
      setPlannedTasks([]);
      await loadSpaceData();
      setActiveTab('chat');
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? `HTTP ${err.status}: ${err.message}`
          : 'Erro ao criar Épico e tarefas.';
      setEpicError(msg);
      pushToast(msg, 'error');
    } finally {
      setEpicCreating(false);
    }
  };

  const toggleActionSelection = (turnId: string, actionId: string) => {
    setSelectedActionsByTurn((prev) => ({
      ...prev,
      [turnId]: {
        ...(prev[turnId] || {}),
        [actionId]: !(prev[turnId]?.[actionId] ?? true),
      },
    }));
  };

  const getSelectedActionsForTurn = (turn: ChatTurn): ProposedAction[] => {
    const actions = turn.proposedActions || [];
    const selMap = selectedActionsByTurn[turn.id] || {};
    return actions.filter((a) => selMap[a.id] ?? true);
  };

  const handleApplyActions = async (turn: ChatTurn) => {
    const selected = getSelectedActionsForTurn(turn);
    if (selected.length === 0 || applyingTurnId) return;

    setApplyingTurnId(turn.id);
    try {
      const targetSpace =
        selected[0]?.space_key || activeSpaceKey || 'PDTI';
      const res = await api.applyCopilotActions(targetSpace, selected);
      const codes = [
        ...(res.created_items || []).map((i) => i.code),
        ...(res.updated_items || []).map((i) => i.code),
      ].filter(Boolean);

      setTurns((prev) =>
        prev.map((t) =>
          t.id === turn.id
            ? {
                ...t,
                appliedCount: res.applied_count || selected.length,
                appliedCodes: codes,
              }
            : t
        )
      );

      await loadSpaceData();
      void loadFinOpsStatus();
      pushToast(
        `${res.applied_count || selected.length} ação(ões) do Copiloto aplicada(s) no quadro!`,
        'success'
      );
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? `HTTP ${err.status}: ${err.message}`
          : 'Erro ao aplicar ações do Copiloto no quadro.';
      pushToast(msg, 'error');
    } finally {
      setApplyingTurnId(null);
    }
  };

  const sendPrompt = async (qText: string) => {
    const clean = qText.trim();
    if (!clean || loading) return;
    setQuestion('');
    const userTurn: ChatTurn = {
      id: `u_${Date.now()}`,
      role: 'user',
      content: clean,
    };
    setTurns((p) => [...p, userTurn]);
    setLoading(true);

    if (isOfflineFallback) {
      const blocked = flatItems.filter((x) => x.status === 'BLOCKED');
      const cited = blocked.map((x) => x.code);
      const reply: ChatTurn = {
        id: `b_${Date.now()}`,
        role: 'bot',
        content:
          blocked.length > 0
            ? `### Diagnóstico Local (${activeSpaceKey})\nEncontrei **${blocked.length}** ticket(s) em **BLOCKED** (relógio de SLA pausado):\n` +
              blocked
                .map(
                  (b) =>
                    `- **${b.code}** (${b.assignee_name}): ${b.blocked_reason || b.title}`
                )
                .join('\n')
            : `Todos os ${flatItems.length} tickets do espaço **${activeSpaceKey}** estão fluindo sem bloqueios ativos.`,
        citedCodes: cited,
        meta: 'local-n0-fallback · 8 ms',
      };
      setTurns((p) => [...p, reply]);
      setLoading(false);
      return;
    }

    try {
      const res = await api.askCopilot(activeSpaceKey, clean);
      const turnId = `b_${Date.now()}`;
      const proposed = Array.isArray(res.proposed_actions)
        ? res.proposed_actions
        : [];
      const questions = Array.isArray(res.questions) ? res.questions : [];

      if (proposed.length > 0) {
        const initSel: Record<string, boolean> = {};
        proposed.forEach((a) => {
          initSel[a.id] = true;
        });
        setSelectedActionsByTurn((prev) => ({ ...prev, [turnId]: initSel }));
      }

      if (res.spend_24h) {
        setFinOpsStatus(res.spend_24h);
      } else {
        void loadFinOpsStatus();
      }

      setTurns((p) => [
        ...p,
        {
          id: turnId,
          role: 'bot',
          content: res.answer_markdown,
          citedCodes: res.cited_codes || [],
          proposedActions: proposed,
          questions,
          meta: `${res.model || 'copiloto-permaneo'} · ${res.latency_ms ?? 0} ms`,
        },
      ]);
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? `HTTP ${err.status}: ${err.message}`
          : 'Não foi possível consultar o Copiloto IA agora.';
      setTurns((p) => [
        ...p,
        {
          id: `err_${Date.now()}`,
          role: 'bot',
          content: `> ⚠️ ${msg}`,
        },
      ]);
    } finally {
      setLoading(false);
    }
  };

  return (
    <section
      className="pm-copilot-panel"
      style={{ width: 'min(470px, 94vw)' }}
      aria-label="Copiloto IA Grupo Permaneo"
    >
      <div
        style={{
          padding: '13px 16px',
          background: '#051235',
          color: '#FFFFFF',
          borderBottom: '1px solid rgba(255, 255, 255, 0.1)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
          <Sparkles size={17} color="#A5A8E8" />
          <div>
            <div style={{ fontWeight: 700, fontSize: 13.5 }}>
              Copiloto Agêntico · PermaPlan &amp; PermaTrack
            </div>
            <div style={{ fontSize: 11, color: '#CBD5E8' }}>
              Contexto auditado + ACTIONS revisáveis com aprovação humana
            </div>
          </div>
        </div>

        <button
          type="button"
          className="pm-btn pm-btn-icon"
          style={{
            width: 28,
            height: 28,
            background: 'rgba(255,255,255,0.1)',
            borderColor: 'rgba(255,255,255,0.18)',
            color: '#FFFFFF',
          }}
          onClick={() => setCopilotOpen(false)}
          aria-label="Fechar Copiloto"
        >
          <X size={15} />
        </button>
      </div>

      {/* Abas Unificadas: Chat & Ações | Planejar Épico */}
      <div
        role="tablist"
        aria-label="Modos do Copiloto IA"
        style={{
          display: 'flex',
          background: 'var(--surface)',
          borderBottom: '1px solid var(--border)',
          padding: '0 12px',
          gap: 6,
          flexShrink: 0,
        }}
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'chat'}
          onClick={() => setActiveTab('chat')}
          style={{
            flex: 1,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 6,
            padding: '9px 10px',
            border: 'none',
            background: 'transparent',
            borderBottom:
              activeTab === 'chat'
                ? '2.5px solid #6467C1'
                : '2.5px solid transparent',
            color: activeTab === 'chat' ? '#051235' : 'var(--muted)',
            fontWeight: 700,
            fontSize: 12.5,
            cursor: 'pointer',
            fontFamily: 'inherit',
          }}
        >
          <Sparkles size={13} />
          <span>Chat &amp; Ações IA</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'epic_planner'}
          onClick={() => setActiveTab('epic_planner')}
          style={{
            flex: 1,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 6,
            padding: '9px 10px',
            border: 'none',
            background: 'transparent',
            borderBottom:
              activeTab === 'epic_planner'
                ? '2.5px solid #6467C1'
                : '2.5px solid transparent',
            color: activeTab === 'epic_planner' ? '#051235' : 'var(--muted)',
            fontWeight: 700,
            fontSize: 12.5,
            cursor: 'pointer',
            fontFamily: 'inherit',
          }}
        >
          <Wand2 size={13} />
          <span>Planejar Épico IA</span>
        </button>
      </div>

      {activeTab === 'epic_planner' ? (
        <div
          role="tabpanel"
          style={{
            flex: 1,
            overflowY: 'auto',
            padding: 14,
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
            background: 'var(--bg-deep)',
          }}
        >
          <form
            onSubmit={handleGenerateEpicPlan}
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
              padding: 12,
              borderRadius: 10,
              background: 'var(--surface)',
              border: '1px solid var(--border)',
            }}
          >
            <div style={{ fontSize: 12.5, fontWeight: 700, color: '#051235' }}>
              Decompor Épico em Tarefas · Espaço {activeSpaceKey || 'PDTI'}
            </div>
            <label className="pm-field-label">
              <span>Título do Épico *</span>
              <input
                type="text"
                className="pm-input"
                placeholder="Ex.: Campanha XPTO · Lançamento Q1"
                value={epicTitle}
                onChange={(e) => setEpicTitle(e.target.value)}
                required
              />
            </label>
            <label className="pm-field-label">
              <span>Objetivo / Escopo (PRD curto) *</span>
              <textarea
                className="pm-input"
                rows={3}
                placeholder="Descreva o objetivo, entregáveis esperados e áreas envolvidas..."
                value={epicObjective}
                onChange={(e) => setEpicObjective(e.target.value)}
                required
              />
            </label>
            {epicError && (
              <div
                style={{
                  fontSize: 12,
                  color: '#991B1B',
                  background: '#FEE2E2',
                  border: '1px solid #FECACA',
                  borderRadius: 8,
                  padding: '6px 10px',
                }}
              >
                {epicError}
              </div>
            )}
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              {plannedEpic && (
                <button
                  type="button"
                  className="pm-btn pm-btn-sm"
                  onClick={() => {
                    setPlannedEpic(null);
                    setPlannedTasks([]);
                    setEpicError(null);
                  }}
                >
                  Limpar
                </button>
              )}
              <button
                type="submit"
                className="pm-btn pm-btn-indigo"
                disabled={epicGenerating || !epicTitle.trim() || !epicObjective.trim()}
              >
                {epicGenerating ? (
                  <Loader2 size={14} className="pm-spin" />
                ) : (
                  <Wand2 size={14} />
                )}
                <span>
                  {epicGenerating ? 'Estruturando...' : 'Gerar Estrutura com IA'}
                </span>
              </button>
            </div>
          </form>

          {plannedEpic && (
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
                padding: 12,
                borderRadius: 10,
                background: 'var(--surface)',
                border: '1px solid #C7CBF0',
              }}
            >
              <div style={{ fontSize: 13, fontWeight: 700, color: '#051235' }}>
                ⚡ {plannedEpic.title}
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                {plannedTasks.filter((t) => t._included).length} de{' '}
                {plannedTasks.length} tarefa(s) selecionada(s) para criação
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                {plannedTasks.map((task) => {
                  const pMeta = getPriorityMeta(task.priority, priorities);
                  return (
                    <div
                      key={task._localId}
                      style={{
                        padding: '8px 10px',
                        borderRadius: 8,
                        background: task._included ? '#F8F9FE' : 'var(--bg-subtle)',
                        border: task._included
                          ? '1px solid #D5D9F2'
                          : '1px solid var(--border)',
                        opacity: task._included ? 1 : 0.58,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 6,
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 8,
                        }}
                      >
                        <button
                          type="button"
                          onClick={() =>
                            setPlannedTasks((prev) =>
                              prev.map((x) =>
                                x._localId === task._localId
                                  ? { ...x, _included: !x._included }
                                  : x
                              )
                            )
                          }
                          style={{
                            border: 'none',
                            background: 'transparent',
                            color: '#6467C1',
                            cursor: 'pointer',
                            padding: 0,
                            display: 'inline-flex',
                          }}
                          aria-label="Incluir tarefa"
                        >
                          {task._included ? (
                            <CheckSquare size={15} />
                          ) : (
                            <Square size={15} />
                          )}
                        </button>
                        <input
                          type="text"
                          className="pm-input"
                          style={{ height: 28, fontSize: 12, flex: 1 }}
                          value={task.title}
                          onChange={(e) =>
                            setPlannedTasks((prev) =>
                              prev.map((x) =>
                                x._localId === task._localId
                                  ? { ...x, title: e.target.value }
                                  : x
                              )
                            )
                          }
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setPlannedTasks((prev) =>
                              prev.filter((x) => x._localId !== task._localId)
                            )
                          }
                          style={{
                            border: 'none',
                            background: 'transparent',
                            color: '#DC4C4C',
                            cursor: 'pointer',
                            padding: 2,
                          }}
                          title="Remover tarefa"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                          flexWrap: 'wrap',
                          paddingLeft: 22,
                        }}
                      >
                        <select
                          className="pm-select"
                          style={{ height: 24, fontSize: 11 }}
                          value={task.priority || 'medium'}
                          onChange={(e) =>
                            setPlannedTasks((prev) =>
                              prev.map((x) =>
                                x._localId === task._localId
                                  ? { ...x, priority: e.target.value as Priority }
                                  : x
                              )
                            )
                          }
                        >
                          {priorities.map((pr) => (
                            <option key={pr.key} value={pr.key}>
                              {pr.label}
                            </option>
                          ))}
                        </select>
                        <input
                          type="number"
                          min={0.5}
                          step={0.5}
                          className="pm-input"
                          style={{ width: 64, height: 24, fontSize: 11 }}
                          value={task.estimated_hours ?? 8}
                          onChange={(e) =>
                            setPlannedTasks((prev) =>
                              prev.map((x) =>
                                x._localId === task._localId
                                  ? {
                                      ...x,
                                      estimated_hours: Number(e.target.value),
                                    }
                                  : x
                              )
                            )
                          }
                          title="Horas estimadas"
                        />
                        <span
                          style={{
                            fontSize: 10.5,
                            fontWeight: 700,
                            color: pMeta.color,
                          }}
                        >
                          h
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>

              <button
                type="button"
                className="pm-btn pm-btn-primary"
                style={{ justifyContent: 'center' }}
                disabled={epicCreating}
                onClick={handleConfirmCreateEpic}
              >
                {epicCreating ? (
                  <Loader2 size={14} className="pm-spin" />
                ) : (
                  <CheckCircle2 size={14} />
                )}
                <span>
                  {epicCreating
                    ? 'Criando Épico e Tarefas...'
                    : `Criar Épico + ${plannedTasks.filter((t) => t._included).length} Tarefa(s)`}
                </span>
              </button>
            </div>
          )}
        </div>
      ) : (
      <>
      <div
        style={{
          flex: 1,
          overflowY: 'auto',
          padding: 14,
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
          background: 'var(--bg-deep)',
        }}
      >
        {turns.map((t) => {
          const selectedForTurn = getSelectedActionsForTurn(t);
          const isApplied = typeof t.appliedCount === 'number' && t.appliedCount > 0;
          const isApplying = applyingTurnId === t.id;

          return (
            <div
              key={t.id}
              style={{
                flexShrink: 0,
                alignSelf: t.role === 'user' ? 'flex-end' : 'flex-start',
                maxWidth: '94%',
                padding: '9px 12px',
                borderRadius: 9,
                background:
                  t.role === 'user' ? 'var(--primary-bg)' : 'var(--surface)',
                color: t.role === 'user' ? 'var(--primary-fg)' : 'var(--text)',
                border:
                  t.role === 'bot' ? '1px solid var(--border)' : 'none',
                fontSize: 13,
              }}
            >
              {t.role === 'user' ? (
                <div style={{ fontWeight: 600 }}>{t.content}</div>
              ) : (
                <>
                  <MarkdownView
                    content={t.content}
                    onClickTicketCode={(code) => openTicketDrawer(code)}
                  />

                  {/* Perguntas de Esclarecimento da IA */}
                  {t.questions && t.questions.length > 0 && (
                    <div
                      style={{
                        marginTop: 10,
                        padding: '8px 10px',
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
                        <span>Perguntas de esclarecimento</span>
                      </div>
                      <ul style={{ margin: 0, paddingLeft: 16 }}>
                        {t.questions.map((qItem, idx) => (
                          <li key={idx} style={{ marginBottom: 2 }}>
                            <button
                              type="button"
                              onClick={() => setQuestion(qItem)}
                              style={{
                                border: 0,
                                background: 'transparent',
                                padding: 0,
                                textAlign: 'left',
                                color: '#92400E',
                                fontFamily: 'inherit',
                                fontSize: 12,
                                cursor: 'pointer',
                                textDecoration: 'underline',
                              }}
                              title="Clique para responder no campo de entrada"
                            >
                              {qItem}
                            </button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {/* Cartões Revisáveis de ACTIONS: (F1) */}
                  {t.proposedActions && t.proposedActions.length > 0 && (
                    <div
                      style={{
                        marginTop: 10,
                        padding: 10,
                        borderRadius: 10,
                        background: '#EEF0FA',
                        border: '1px solid #D8DCF2',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 6,
                          fontSize: 11.5,
                          fontWeight: 800,
                          color: '#051235',
                        }}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                          <Wand2 size={13} color="#6467C1" />
                          Ações Propostas ({t.proposedActions.length})
                        </span>
                        {isApplied && (
                          <span
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              fontSize: 10.5,
                              color: '#15803D',
                              background: '#DCFCE7',
                              border: '1px solid #BBF7D0',
                              padding: '1px 7px',
                              borderRadius: 999,
                            }}
                          >
                            <CheckCircle2 size={11} />
                            Aplicado ({t.appliedCount})
                          </span>
                        )}
                      </div>

                      <div
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 6,
                        }}
                      >
                        {t.proposedActions.map((act) => {
                          const checked =
                            selectedActionsByTurn[t.id]?.[act.id] ?? true;
                          return (
                            <label
                              key={act.id}
                              style={{
                                display: 'flex',
                                alignItems: 'flex-start',
                                gap: 8,
                                padding: '8px 10px',
                                borderRadius: 8,
                                background: '#FFFFFF',
                                border: checked
                                  ? '1px solid #6467C1'
                                  : '1px solid #E2E7F1',
                                cursor: isApplied ? 'default' : 'pointer',
                                opacity: checked || isApplied ? 1 : 0.62,
                              }}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={isApplied || isApplying}
                                onChange={() =>
                                  toggleActionSelection(t.id, act.id)
                                }
                                style={{ marginTop: 2, flexShrink: 0 }}
                              />
                              <div style={{ minWidth: 0, flex: 1 }}>
                                <div
                                  style={{
                                    display: 'flex',
                                    flexWrap: 'wrap',
                                    alignItems: 'center',
                                    gap: 4,
                                    marginBottom: 3,
                                  }}
                                >
                                  <span
                                    style={{
                                      fontSize: 9.5,
                                      fontWeight: 800,
                                      padding: '1px 6px',
                                      borderRadius: 4,
                                      background: '#051235',
                                      color: '#FFFFFF',
                                    }}
                                  >
                                    {act.item_type ||
                                      ACTION_TYPE_LABELS[act.action_type] ||
                                      act.action_type}
                                  </span>
                                  {(act.space_key || activeSpaceKey) && (
                                    <span
                                      style={{
                                        fontSize: 9.5,
                                        fontWeight: 700,
                                        padding: '1px 6px',
                                        borderRadius: 4,
                                        background: '#EEF0FA',
                                        color: '#3A4183',
                                        border: '1px solid #D8DCF2',
                                      }}
                                    >
                                      {act.space_key || activeSpaceKey}
                                    </span>
                                  )}
                                  {act.area && (
                                    <span
                                      style={{
                                        fontSize: 9.5,
                                        fontWeight: 600,
                                        padding: '1px 6px',
                                        borderRadius: 4,
                                        background: '#F0F3F9',
                                        color: '#475569',
                                      }}
                                    >
                                      {act.area}
                                    </span>
                                  )}
                                  {act.priority && (
                                    <span
                                      style={{
                                        fontSize: 9.5,
                                        fontWeight: 700,
                                        padding: '1px 6px',
                                        borderRadius: 4,
                                        background:
                                          act.priority === 'high'
                                            ? '#FFEDD5'
                                            : '#EFF6FF',
                                        color:
                                          act.priority === 'high'
                                            ? '#9A3412'
                                            : '#1D4ED8',
                                      }}
                                    >
                                      {act.priority}
                                    </span>
                                  )}
                                  {typeof act.estimated_hours === 'number' &&
                                    act.estimated_hours > 0 && (
                                      <span
                                        className="tabular-nums"
                                        style={{
                                          fontSize: 9.5,
                                          fontWeight: 600,
                                          color: '#526077',
                                        }}
                                      >
                                        {act.estimated_hours}h
                                      </span>
                                    )}
                                </div>

                                <div
                                  style={{
                                    fontWeight: 700,
                                    fontSize: 12,
                                    color: '#051235',
                                    lineHeight: 1.35,
                                  }}
                                >
                                  {act.title}
                                </div>
                                {act.reason && (
                                  <div
                                    style={{
                                      fontSize: 11,
                                      color: '#526077',
                                      marginTop: 2,
                                    }}
                                  >
                                    {act.reason}
                                  </div>
                                )}
                              </div>
                            </label>
                          );
                        })}
                      </div>

                      {!isApplied ? (
                        <button
                          type="button"
                          className="pm-btn pm-btn-primary pm-btn-sm"
                          style={{ width: '100%', justifyContent: 'center' }}
                          disabled={selectedForTurn.length === 0 || isApplying}
                          onClick={() => handleApplyActions(t)}
                        >
                          <CheckCircle2 size={13} />
                          <span>
                            {isApplying
                              ? 'Aplicando ações no quadro...'
                              : `Aprovar e Aplicar no Quadro (${selectedForTurn.length})`}
                          </span>
                        </button>
                      ) : (
                        t.appliedCodes &&
                        t.appliedCodes.length > 0 && (
                          <div
                            style={{
                              display: 'flex',
                              flexWrap: 'wrap',
                              gap: 5,
                            }}
                          >
                            {t.appliedCodes.map((code) => (
                              <button
                                key={code}
                                type="button"
                                className="pm-cite-pill"
                                onClick={() => openTicketDrawer(code)}
                              >
                                ✓ {code}
                              </button>
                            ))}
                          </div>
                        )
                      )}
                    </div>
                  )}

                  {t.citedCodes && t.citedCodes.length > 0 && (
                    <div
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        gap: 5,
                        marginTop: 8,
                      }}
                    >
                      {t.citedCodes.map((c) => (
                        <button
                          key={c}
                          type="button"
                          className="pm-cite-pill"
                          onClick={() => openTicketDrawer(c)}
                        >
                          🎫 {c}
                        </button>
                      ))}
                    </div>
                  )}
                  {t.meta && (
                    <div
                      style={{
                        fontSize: 10,
                        color: 'var(--muted)',
                        marginTop: 6,
                        textAlign: 'right',
                      }}
                    >
                      {t.meta}
                    </div>
                  )}
                </>
              )}
            </div>
          );
        })}
        {loading && (
          <div style={{ fontSize: 12, color: 'var(--muted)', flexShrink: 0 }}>
            ✨ Analisando contexto factual dos tickets e gerando plano de ações...
          </div>
        )}
      </div>

      {/* Sugestões Rápidas */}
      <div
        style={{
          padding: '7px 10px',
          borderTop: '1px solid var(--border-subtle)',
          background: 'var(--surface)',
          display: 'flex',
          gap: 6,
          overflowX: 'auto',
        }}
      >
        {QUICK_PROMPTS.map((qp) => (
          <button
            key={qp}
            type="button"
            className="pm-btn pm-btn-sm"
            style={{ fontSize: 11, whiteSpace: 'nowrap', flexShrink: 0 }}
            onClick={() => sendPrompt(qp)}
            title={qp}
          >
            {qp.slice(0, 38)}…
          </button>
        ))}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          sendPrompt(question);
        }}
        style={{
          padding: 10,
          borderTop: '1px solid var(--border)',
          background: 'var(--surface-2)',
          display: 'flex',
          gap: 8,
        }}
      >
        <input
          className="pm-input"
          placeholder="Pergunte ou peça para criar épicos/tarefas..."
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
        />
        <button
          type="submit"
          disabled={loading}
          className="pm-btn pm-btn-primary pm-btn-icon"
          aria-label="Enviar pergunta"
        >
          <Send size={15} />
        </button>
      </form>
      </>
      )}
    </section>
  );
};
