import React, { useEffect, useId, useRef, useState } from 'react';
import {
  CheckSquare,
  Loader2,
  Sparkles,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { api, ApiError } from '../api/client';
import { useAppStore } from '../store/useAppStore';
import type {
  AiPlanEpicResponse,
  AiPlannedTask,
  Priority,
} from '../types/contract';
import { addDaysYmd, getPriorityMeta, getTodayBrtYmd } from '../utils/format';

interface EditablePlannedTask extends AiPlannedTask {
  _localId: string;
  _included: boolean;
}

export const AiEpicPlannerModal: React.FC = () => {
  const isOpen = useAppStore((s) => s.isAiEpicModalOpen);
  const setOpen = useAppStore((s) => s.setAiEpicModalOpen);
  const activeSpaceKey = useAppStore((s) => s.activeSpaceKey);
  const isOfflineFallback = useAppStore((s) => s.isOfflineFallback);
  const priorities = useAppStore((s) => s.schema.priorities);
  const statuses = useAppStore((s) => s.schema.statuses);
  const usersDirectory = useAppStore((s) => s.usersDirectory);
  const currentUser = useAppStore((s) => s.currentUser);
  const createWorkItem = useAppStore((s) => s.createWorkItem);
  const pushToast = useAppStore((s) => s.pushToast);

  const dlgRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();

  const [epicTitle, setEpicTitle] = useState('');
  const [objective, setObjective] = useState('');
  const [generating, setGenerating] = useState(false);
  const [creating, setCreating] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [plannedEpic, setPlannedEpic] =
    useState<AiPlanEpicResponse['epic'] | null>(null);
  const [plannedTasks, setPlannedTasks] = useState<EditablePlannedTask[]>([]);

  useEffect(() => {
    const dlg = dlgRef.current;
    if (!dlg) return;
    if (isOpen) {
      setErrorMsg(null);
      if (!dlg.open) dlg.showModal();
    } else if (dlg.open) {
      dlg.close();
    }
  }, [isOpen]);

  const handleClose = () => {
    if (generating || creating) return;
    setOpen(false);
  };

  const handleReset = () => {
    setPlannedEpic(null);
    setPlannedTasks([]);
    setErrorMsg(null);
  };

  const resolveAssigneeId = (task: AiPlannedTask): string => {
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

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!epicTitle.trim() || !objective.trim()) {
      setErrorMsg('Preencha o título do Épico e o objetivo/PRD.');
      return;
    }
    setGenerating(true);
    setErrorMsg(null);

    try {
      let res: AiPlanEpicResponse;
      if (isOfflineFallback) {
        const today = getTodayBrtYmd();
        res = {
          epic: {
            title: epicTitle.trim(),
            description: objective.trim(),
            priority: 'high',
            estimated_hours: 32,
            area: currentUser.area || 'Dados & IA',
            start_date: today,
            due_date: addDaysYmd(today, 14),
          },
          tasks: [
            {
              title: `Especificação técnica e arquitetura — ${epicTitle.trim()}`,
              item_type: 'Task',
              estimated_hours: 8,
              priority: 'high',
              suggested_assignee_id: currentUser.id,
              suggested_assignee_name: currentUser.name,
              start_date: today,
              due_date: addDaysYmd(today, 4),
            },
            {
              title: `Implementação core e integrações — ${epicTitle.trim()}`,
              item_type: 'Task',
              estimated_hours: 16,
              priority: 'high',
              suggested_assignee_id: usersDirectory[1]?.id || currentUser.id,
              suggested_assignee_name:
                usersDirectory[1]?.name || currentUser.name,
              start_date: addDaysYmd(today, 4),
              due_date: addDaysYmd(today, 10),
            },
            {
              title: `Validação QA, testes E2E e homologação — ${epicTitle.trim()}`,
              item_type: 'Task',
              estimated_hours: 8,
              priority: 'medium',
              suggested_assignee_id: currentUser.id,
              suggested_assignee_name: currentUser.name,
              start_date: addDaysYmd(today, 10),
              due_date: addDaysYmd(today, 14),
            },
          ],
          model: 'offline-demo-planner',
        };
      } else {
        res = await api.planEpicWithAi(activeSpaceKey, {
          title: epicTitle.trim(),
          objective: objective.trim(),
        });
      }

      setPlannedEpic({
        title: res.epic?.title || epicTitle.trim(),
        description: res.epic?.description || objective.trim(),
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
          _localId: `ai-task-${idx}-${Date.now()}`,
          _included: true,
          estimated_hours: Number(t.estimated_hours ?? 8),
          priority: t.priority || 'medium',
          suggested_assignee_id: resolveAssigneeId(t),
        }))
      );
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? `HTTP ${err.status}: ${err.message}`
          : err instanceof Error
            ? err.message
            : 'Falha ao gerar plano com IA.';
      setErrorMsg(msg);
      pushToast(msg, 'error');
    } finally {
      setGenerating(false);
    }
  };

  const handleConfirmCreate = async () => {
    if (!plannedEpic) return;
    const selectedTasks = plannedTasks.filter(
      (t) => t._included && t.title.trim()
    );
    setCreating(true);
    setErrorMsg(null);

    const today = getTodayBrtYmd();
    const defaultStatus = statuses[0]?.key || 'BACKLOG';
    const totalTaskHours = selectedTasks.reduce(
      (acc, t) => acc + (Number(t.estimated_hours) || 0),
      0
    );

    try {
      const createdEpic = await createWorkItem({
        title: plannedEpic.title.trim(),
        description: plannedEpic.description || objective.trim(),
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
        setErrorMsg('Não foi possível criar o Épico no servidor.');
        setCreating(false);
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
          area: task.area || plannedEpic.area || currentUser.area || 'Dados & IA',
          start_date: task.start_date || plannedEpic.start_date || today,
          due_date:
            task.due_date || plannedEpic.due_date || addDaysYmd(today, 7),
          estimated_hours: Number(task.estimated_hours) || 8,
        });
        if (created) createdTasksCount += 1;
      }

      pushToast(
        `Épico ${createdEpic.code} criado com ${createdTasksCount} task(s)!`,
        'success'
      );
      setEpicTitle('');
      setObjective('');
      handleReset();
      setOpen(false);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Erro ao criar cards planejados.';
      setErrorMsg(msg);
      pushToast(msg, 'error');
    } finally {
      setCreating(false);
    }
  };

  const toggleTaskIncluded = (localId: string) => {
    setPlannedTasks((prev) =>
      prev.map((t) =>
        t._localId === localId ? { ...t, _included: !t._included } : t
      )
    );
  };

  const updateTaskField = <K extends keyof EditablePlannedTask>(
    localId: string,
    field: K,
    value: EditablePlannedTask[K]
  ) => {
    setPlannedTasks((prev) =>
      prev.map((t) => (t._localId === localId ? { ...t, [field]: value } : t))
    );
  };

  const removeTask = (localId: string) => {
    setPlannedTasks((prev) => prev.filter((t) => t._localId !== localId));
  };

  const includedCount = plannedTasks.filter((t) => t._included).length;
  const totalEstimatedHours = plannedTasks
    .filter((t) => t._included)
    .reduce((acc, t) => acc + (Number(t.estimated_hours) || 0), 0);

  return (
    <dialog
      ref={dlgRef}
      className="pm-modal pm-modal-lg"
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        handleClose();
      }}
      onClick={(e) => {
        if (e.target === dlgRef.current) handleClose();
      }}
    >
      <div className="pm-modal-hd">
        <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
          <Sparkles size={17} style={{ color: '#6467C1' }} />
          <h2 id={titleId}>Planejar Épico com IA · Espaço {activeSpaceKey}</h2>
        </div>
        <button
          type="button"
          className="pm-btn pm-btn-icon"
          onClick={handleClose}
          disabled={generating || creating}
          aria-label="Fechar modal"
        >
          <X size={16} />
        </button>
      </div>

      <div className="pm-modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <form onSubmit={handleGenerate} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="pm-field">
            <label htmlFor="ai-epic-title">Título do Épico</label>
            <input
              id="ai-epic-title"
              className="pm-input"
              value={epicTitle}
              onChange={(e) => setEpicTitle(e.target.value)}
              placeholder="Ex.: Integração ERP + Portal de Fornecedores Q3"
              disabled={generating || creating}
              required
            />
          </div>

          <div className="pm-field">
            <label htmlFor="ai-epic-objective">Objetivo / PRD resumido</label>
            <textarea
              id="ai-epic-objective"
              className="pm-textarea"
              rows={3}
              value={objective}
              onChange={(e) => setObjective(e.target.value)}
              placeholder="Descreva o escopo, entregas esperadas, restrições e critério de sucesso para a IA decompor em Tasks..."
              disabled={generating || creating}
              required
            />
          </div>

          {errorMsg && (
            <div
              style={{
                padding: '9px 12px',
                borderRadius: 8,
                background: '#FEE2E2',
                border: '1px solid #FECACA',
                color: '#B91C1C',
                fontSize: 12.5,
                fontWeight: 600,
              }}
            >
              {errorMsg}
            </div>
          )}

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <span style={{ fontSize: 12, color: 'var(--muted)' }}>
              A IA gera a estrutura de Épico + Tasks para sua revisão antes de gravar no banco.
            </span>
            <button
              type="submit"
              className="pm-btn pm-btn-indigo"
              disabled={generating || creating || !epicTitle.trim() || !objective.trim()}
            >
              {generating ? (
                <>
                  <Loader2 size={14} className="pm-spin" />
                  <span>Gerando Plano...</span>
                </>
              ) : (
                <>
                  <Sparkles size={14} />
                  <span>{plannedEpic ? 'Regerar Plano' : 'Gerar Plano com IA'}</span>
                </>
              )}
            </button>
          </div>
        </form>

        {plannedEpic && (
          <div
            style={{
              border: '1px solid var(--border)',
              borderRadius: 10,
              background: 'var(--bg-deep)',
              padding: 14,
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                paddingBottom: 10,
                borderBottom: '1px solid var(--border-subtle)',
              }}
            >
              <div style={{ minWidth: 0, flex: 1 }}>
                <div
                  style={{
                    fontSize: 10.5,
                    fontWeight: 700,
                    textTransform: 'uppercase',
                    letterSpacing: 0.6,
                    color: '#6467C1',
                    marginBottom: 4,
                  }}
                >
                  Épico Sugerido (Revisão Humana)
                </div>
                <input
                  className="pm-input"
                  value={plannedEpic.title}
                  onChange={(e) =>
                    setPlannedEpic((prev) =>
                      prev ? { ...prev, title: e.target.value } : prev
                    )
                  }
                  disabled={creating}
                  style={{ fontWeight: 700 }}
                />
              </div>

              <div style={{ textAlign: 'right', flexShrink: 0 }}>
                <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                  Tasks selecionadas
                </div>
                <div style={{ fontSize: 14, fontWeight: 800 }} className="tabular-nums">
                  {includedCount}/{plannedTasks.length} · {totalEstimatedHours}h
                </div>
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 280, overflowY: 'auto' }}>
              {plannedTasks.length === 0 ? (
                <div style={{ fontSize: 12.5, color: 'var(--muted)', padding: 12, textAlign: 'center' }}>
                  Nenhuma task sugerida.
                </div>
              ) : (
                plannedTasks.map((task) => {
                  const prioMeta = getPriorityMeta(task.priority, priorities);
                  return (
                    <div
                      key={task._localId}
                      style={{
                        display: 'grid',
                        gridTemplateColumns: '24px 1fr 78px 115px 150px 26px',
                        gap: 8,
                        alignItems: 'center',
                        padding: '7px 9px',
                        borderRadius: 8,
                        background: 'var(--surface)',
                        border: '1px solid var(--border-subtle)',
                        opacity: task._included ? 1 : 0.55,
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => toggleTaskIncluded(task._localId)}
                        disabled={creating}
                        title={task._included ? 'Desmarcar task' : 'Incluir task'}
                        style={{
                          border: 0,
                          background: 'transparent',
                          color: task._included ? '#6467C1' : 'var(--muted)',
                          cursor: 'pointer',
                          padding: 0,
                          display: 'inline-flex',
                        }}
                      >
                        {task._included ? <CheckSquare size={16} /> : <Square size={16} />}
                      </button>

                      <input
                        className="pm-input"
                        style={{ padding: '4px 8px', fontSize: 12.5 }}
                        value={task.title}
                        disabled={creating}
                        onChange={(e) =>
                          updateTaskField(task._localId, 'title', e.target.value)
                        }
                      />

                      <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                        <input
                          type="number"
                          min={0.5}
                          step={0.5}
                          className="pm-input tabular-nums"
                          style={{ padding: '4px 6px', fontSize: 12, width: '100%' }}
                          value={task.estimated_hours}
                          disabled={creating}
                          onChange={(e) =>
                            updateTaskField(
                              task._localId,
                              'estimated_hours',
                              Number(e.target.value) || 0
                            )
                          }
                          title="Horas estimadas"
                        />
                        <span style={{ fontSize: 11, color: 'var(--muted)' }}>h</span>
                      </div>

                      <select
                        className="pm-select"
                        style={{
                          padding: '4px 6px',
                          fontSize: 11.5,
                          background: prioMeta.bg,
                          color: prioMeta.color,
                        }}
                        value={task.priority}
                        disabled={creating}
                        onChange={(e) =>
                          updateTaskField(
                            task._localId,
                            'priority',
                            e.target.value as Priority
                          )
                        }
                      >
                        {priorities.map((p) => (
                          <option key={p.key} value={p.key}>
                            {p.label}
                          </option>
                        ))}
                      </select>

                      <select
                        className="pm-select"
                        style={{ padding: '4px 6px', fontSize: 11.5 }}
                        value={task.suggested_assignee_id || ''}
                        disabled={creating}
                        onChange={(e) =>
                          updateTaskField(
                            task._localId,
                            'suggested_assignee_id',
                            e.target.value
                          )
                        }
                      >
                        {usersDirectory.map((u) => (
                          <option key={u.id} value={u.id}>
                            {u.name}
                          </option>
                        ))}
                      </select>

                      <button
                        type="button"
                        onClick={() => removeTask(task._localId)}
                        disabled={creating}
                        title="Remover sugestão"
                        style={{
                          border: 0,
                          background: 'transparent',
                          color: '#B91C1C',
                          cursor: 'pointer',
                          padding: 2,
                          display: 'inline-flex',
                        }}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}
      </div>

      <div className="pm-modal-ft">
        <button
          type="button"
          className="pm-btn"
          onClick={handleClose}
          disabled={generating || creating}
        >
          Cancelar
        </button>
        {plannedEpic && (
          <button
            type="button"
            className="pm-btn pm-btn-primary"
            onClick={handleConfirmCreate}
            disabled={creating || generating || !plannedEpic.title.trim()}
          >
            {creating ? (
              <>
                <Loader2 size={14} className="pm-spin" />
                <span>Criando Cards...</span>
              </>
            ) : (
              <span>
                Confirmar e Criar Épico + {includedCount} Task(s)
              </span>
            )}
          </button>
        )}
      </div>
    </dialog>
  );
};
