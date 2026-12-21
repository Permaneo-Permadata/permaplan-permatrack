import React, { useEffect, useId, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  FolderPlus,
  Flag,
  KeyRound,
  PauseCircle,
  Plus,
  ShieldCheck,
  Sliders,
  Trash2,
  X,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import type {
  CustomFieldType,
  ItemType,
  Priority,
  PriorityDef,
  SlaBehavior,
} from '../types/contract';
import {
  addDaysYmd,
  getTodayBrtYmd,
  PRIORITY_COLOR_OPTIONS,
  STATUS_COLOR_OPTIONS,
} from '../utils/format';

declare global {
  interface Window {
    google?: {
      accounts?: {
        id?: {
          initialize: (cfg: {
            client_id: string;
            callback: (resp: { credential?: string }) => void;
          }) => void;
          renderButton: (
            el: HTMLElement,
            opts: Record<string, unknown>
          ) => void;
        };
      };
    };
  }
}

/* ==================== 1. MODAL CRIAR NOVO TICKET ==================== */
export const CreateTicketModal: React.FC = () => {
  const prefill = useAppStore((s) => s.createModalPrefill);
  const closeCreateModal = useAppStore((s) => s.closeCreateModal);
  const createWorkItem = useAppStore((s) => s.createWorkItem);
  const statuses = useAppStore((s) => s.schema.statuses);
  const priorities = useAppStore((s) => s.schema.priorities);
  const usersDirectory = useAppStore((s) => s.usersDirectory);
  const currentUser = useAppStore((s) => s.currentUser);
  const flatItems = useAppStore((s) => s.flatItems);

  const dlgRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();

  const today = getTodayBrtYmd();
  const [title, setTitle] = useState('');
  const [itemType, setItemType] = useState<ItemType>('Task');
  const [status, setStatus] = useState('BACKLOG');
  const [priority, setPriority] = useState<Priority>('medium');
  const [assigneeId, setAssigneeId] = useState(currentUser.id);
  const [area, setArea] = useState(currentUser.area || 'Dados & IA');
  const [parentId, setParentId] = useState<string>('');
  const [startDate, setStartDate] = useState(today);
  const [dueDate, setDueDate] = useState(addDaysYmd(today, 7));
  const [estimatedHours, setEstimatedHours] = useState(8);
  const [description, setDescription] = useState('');

  useEffect(() => {
    const dlg = dlgRef.current;
    if (!dlg) return;
    if (prefill) {
      const freshToday = getTodayBrtYmd();
      const defaultPrio =
        priorities.find((p) => p.key === 'medium')?.key ||
        priorities[0]?.key ||
        'medium';
      setTitle('');
      setDescription('');
      setItemType(prefill.item_type || 'Task');
      setStatus(prefill.status || statuses[0]?.key || 'BACKLOG');
      setPriority(defaultPrio);
      setParentId(prefill.parent_id || '');
      setAssigneeId(currentUser.id);
      setArea(currentUser.area || 'Dados & IA');
      setStartDate(freshToday);
      setDueDate(addDaysYmd(freshToday, 7));
      if (!dlg.open) dlg.showModal();
    } else if (dlg.open) {
      dlg.close();
    }
  }, [prefill, statuses, priorities, currentUser.id, currentUser.area]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    const created = await createWorkItem({
      title: title.trim(),
      item_type: itemType,
      status,
      priority,
      assignee_id: assigneeId,
      area,
      parent_id: parentId || null,
      start_date: startDate || getTodayBrtYmd(),
      due_date: dueDate || startDate || getTodayBrtYmd(),
      estimated_hours: estimatedHours,
      description,
    });
    if (created) {
      closeCreateModal();
    }
  };

  return (
    <dialog
      ref={dlgRef}
      className="pm-dialog"
      aria-labelledby={titleId}
      onClose={closeCreateModal}
      onClick={(e) => {
        if (e.target === dlgRef.current) closeCreateModal();
      }}
    >
      <div className="pm-dialog-hd">
        <h1
          id={titleId}
          style={{
            margin: 0,
            fontSize: 14.5,
            fontWeight: 700,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 7,
          }}
        >
          <Plus size={17} color="#A5A8E8" />
          Criar Novo Ticket{' '}
          {prefill?.parent_code ? `(Filho de ${prefill.parent_code})` : ''}
        </h1>
        <button
          type="button"
          className="pm-btn pm-btn-sm"
          onClick={closeCreateModal}
        >
          <X size={14} />
        </button>
      </div>
      <form onSubmit={handleSubmit} className="pm-dialog-bd">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div>
            <label style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)' }}>
              Título do Ticket *
            </label>
            <input
              required
              autoFocus
              maxLength={255}
              className="pm-input"
              placeholder="Ex.: Automatizar reconciliação financeira na camada Gold"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(3, 1fr)',
              gap: 10,
            }}
          >
            <div>
              <label style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)' }}>
                Tipo
              </label>
              <select
                className="pm-select"
                value={itemType}
                onChange={(e) => setItemType(e.target.value as ItemType)}
              >
                <option value="Epic">⚡ Epic</option>
                <option value="Task">▪ Task</option>
                <option value="Story">◈ Story</option>
                <option value="Bug">● Bug</option>
                <option value="Sub-task">↳ Sub-task</option>
              </select>
            </div>
            <div>
              <label style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)' }}>
                Etapa Inicial
              </label>
              <select
                className="pm-select"
                value={status}
                onChange={(e) => setStatus(e.target.value)}
              >
                {statuses.map((s) => (
                  <option key={s.key} value={s.key}>
                    {s.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)' }}>
                Prioridade
              </label>
              <select
                className="pm-select"
                value={priority}
                onChange={(e) => setPriority(e.target.value)}
              >
                {priorities.map((p) => (
                  <option key={p.key} value={p.key}>
                    {p.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 1fr 1fr',
              gap: 10,
            }}
          >
            <div>
              <label style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)' }}>
                Responsável
              </label>
              <select
                className="pm-select"
                value={assigneeId}
                onChange={(e) => setAssigneeId(e.target.value)}
              >
                {usersDirectory.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.initials} · {u.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)' }}>
                Área
              </label>
              <input
                list="permaneo-areas-list"
                className="pm-input"
                value={area}
                onChange={(e) => setArea(e.target.value)}
              />
            </div>
            <div>
              <label style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)' }}>
                Épico / Ticket Pai
              </label>
              <select
                className="pm-select"
                value={parentId}
                onChange={(e) => setParentId(e.target.value)}
              >
                <option value="">(Raiz / Sem Pai)</option>
                {flatItems
                  .filter((x) => x.level < 2)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.code} — {p.title.slice(0, 32)}
                    </option>
                  ))}
              </select>
            </div>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 1fr 1fr',
              gap: 10,
            }}
          >
            <div>
              <label style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)' }}>
                Data de Início (Hoje)
              </label>
              <input
                type="date"
                className="pm-input tabular-nums"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
              />
            </div>
            <div>
              <label style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)' }}>
                Data de Entrega
              </label>
              <input
                type="date"
                className="pm-input tabular-nums"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
              />
            </div>
            <div>
              <label style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)' }}>
                Horas Estimadas
              </label>
              <input
                type="number"
                step="0.5"
                min="0"
                className="pm-input tabular-nums"
                value={estimatedHours}
                onChange={(e) => setEstimatedHours(Number(e.target.value))}
              />
            </div>
          </div>

          <div>
            <label style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)' }}>
              Descrição Markdown
            </label>
            <textarea
              rows={4}
              className="pm-textarea"
              placeholder="## Escopo e Critérios de Aceite..."
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button
              type="button"
              className="pm-btn"
              onClick={closeCreateModal}
            >
              Cancelar
            </button>
            <button type="submit" className="pm-btn pm-btn-primary">
              Criar Ticket
            </button>
          </div>
        </div>
      </form>
    </dialog>
  );
};

/* ==================== 2. MINI-MODAL JUSTIFICATIVA OBRIGATÓRIA (BLOCKED) ==================== */
export const BlockedReasonModal: React.FC = () => {
  const pendingBlocked = useAppStore((s) => s.pendingBlocked);
  const cancelPendingBlocked = useAppStore((s) => s.cancelPendingBlocked);
  const confirmBlockedTransition = useAppStore(
    (s) => s.confirmBlockedTransition
  );

  const dlgRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const [note, setNote] = useState('');

  useEffect(() => {
    const dlg = dlgRef.current;
    if (!dlg) return;
    if (pendingBlocked) {
      setNote('');
      if (!dlg.open) dlg.showModal();
    } else if (dlg.open) {
      dlg.close();
    }
  }, [pendingBlocked]);

  const handleConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!note.trim()) return;
    await confirmBlockedTransition(note.trim());
  };

  return (
    <dialog
      ref={dlgRef}
      className="pm-dialog narrow"
      aria-labelledby={titleId}
      onClose={cancelPendingBlocked}
      onClick={(e) => {
        if (e.target === dlgRef.current) cancelPendingBlocked();
      }}
    >
      <div className="pm-dialog-hd">
        <h1
          id={titleId}
          style={{
            margin: 0,
            fontSize: 14.5,
            fontWeight: 700,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 7,
          }}
        >
          <PauseCircle size={17} color="#FCA5A5" />
          Justificativa Obrigatória · {pendingBlocked?.statusLabel}
        </h1>
        <button
          type="button"
          className="pm-btn pm-btn-sm"
          onClick={cancelPendingBlocked}
        >
          <X size={14} />
        </button>
      </div>
      <form onSubmit={handleConfirm} className="pm-dialog-bd">
        <p style={{ marginTop: 0, fontSize: 13, color: 'var(--muted)' }}>
          A etapa <strong>{pendingBlocked?.statusLabel}</strong> exige
          justificativa obrigatória auditável e pausa o relógio de SLA do ticket{' '}
          <strong>{pendingBlocked?.itemCode}</strong>.
        </p>
        <textarea
          required
          autoFocus
          rows={3}
          className="pm-textarea"
          placeholder="Descreva o impedimento externo, dependência ou motivo técnico..."
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
        <div
          style={{
            display: 'flex',
            justifyContent: 'flex-end',
            gap: 8,
            marginTop: 14,
          }}
        >
          <button
            type="button"
            className="pm-btn"
            onClick={cancelPendingBlocked}
          >
            Cancelar
          </button>
          <button type="submit" className="pm-btn pm-btn-primary">
            Confirmar &amp; Pausar SLA
          </button>
        </div>
      </form>
    </dialog>
  );
};

/* ==================== 3. MODAL NOVA / EDITAR / EXCLUIR ETAPA NO-CODE (KANBAN + SLA) ==================== */
export const NoCodeStatusModal: React.FC = () => {
  const isOpen = useAppStore((s) => s.isNewStatusModalOpen);
  const editingStatus = useAppStore((s) => s.editingStatus);
  const statuses = useAppStore((s) => s.schema.statuses);
  const activeSpaceKey = useAppStore((s) => s.activeSpaceKey);
  const setNewStatusModalOpen = useAppStore((s) => s.setNewStatusModalOpen);
  const createNoCodeStatus = useAppStore((s) => s.createNoCodeStatus);
  const updateNoCodeStatus = useAppStore((s) => s.updateNoCodeStatus);
  const deleteStatus = useAppStore((s) => s.deleteStatus);

  const dlgRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const [label, setLabel] = useState('');
  const [key, setKey] = useState('');
  const [color, setColor] = useState('#3B82F6');
  const [slaBehavior, setSlaBehavior] = useState<SlaBehavior>('active');
  const [wipLimit, setWipLimit] = useState(0);
  const [requiresNote, setRequiresNote] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    const dlg = dlgRef.current;
    if (!dlg) return;
    if (isOpen) {
      setConfirmDelete(false);
      if (editingStatus) {
        setLabel(editingStatus.label);
        setKey(editingStatus.key);
        setColor((editingStatus.color || '#3B82F6').toUpperCase());
        setSlaBehavior(editingStatus.sla_behavior);
        setWipLimit(editingStatus.wip_limit);
        setRequiresNote(editingStatus.requires_note);
      } else {
        setLabel('');
        setKey('');
        setColor('#3B82F6');
        setSlaBehavior('active');
        setWipLimit(0);
        setRequiresNote(false);
      }
      if (!dlg.open) dlg.showModal();
    } else if (dlg.open) {
      dlg.close();
    }
  }, [isOpen, editingStatus]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!label.trim()) return;
    const computedKey =
      key.trim() ||
      label
        .trim()
        .toUpperCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^A-Z0-9]+/g, '_');

    const ok = editingStatus
      ? await updateNoCodeStatus(editingStatus.id, {
          label: label.trim(),
          color,
          sla_behavior: slaBehavior,
          wip_limit: wipLimit,
          requires_note: requiresNote,
        })
      : await createNoCodeStatus({
          key: computedKey,
          label: label.trim(),
          color,
          sla_behavior: slaBehavior,
          wip_limit: wipLimit,
          requires_note: requiresNote,
        });

    if (ok) setNewStatusModalOpen(false, null);
  };

  const handleDelete = async () => {
    if (!editingStatus || !activeSpaceKey) return;
    const ok = await deleteStatus(activeSpaceKey, editingStatus.id);
    if (ok) {
      setConfirmDelete(false);
      setNewStatusModalOpen(false, null);
    }
  };

  return (
    <dialog
      ref={dlgRef}
      className="pm-dialog narrow"
      aria-labelledby={titleId}
      onClose={() => setNewStatusModalOpen(false, null)}
      onClick={(e) => {
        if (e.target === dlgRef.current) setNewStatusModalOpen(false, null);
      }}
    >
      <div className="pm-dialog-hd">
        <h1
          id={titleId}
          style={{
            margin: 0,
            fontSize: 14.5,
            fontWeight: 700,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 7,
          }}
        >
          <Sliders size={16} color="#A5A8E8" />
          {editingStatus
            ? `Configurar Etapa · ${editingStatus.label}`
            : 'Nova Etapa No-Code & Regra de SLA'}
        </h1>
        <button
          type="button"
          className="pm-btn pm-btn-sm"
          onClick={() => setNewStatusModalOpen(false, null)}
        >
          <X size={14} />
        </button>
      </div>

      <form onSubmit={handleSave} className="pm-dialog-bd">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div>
            <label style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)' }}>
              Nome da Coluna *
            </label>
            <input
              required
              className="pm-input"
              placeholder="Ex.: Homologação QA"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
            />
          </div>

          <div>
            <label style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)' }}>
              Cor Semântica da Etapa (Esteira Grupo Permaneo)
            </label>
            <div style={{ display: 'flex', gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
              {STATUS_COLOR_OPTIONS.map((opt) => {
                const isSelected = color.toUpperCase() === opt.hex.toUpperCase();
                const isWhite = opt.hex.toUpperCase() === '#FFFFFF';
                return (
                  <button
                    key={opt.hex}
                    type="button"
                    title={opt.label}
                    onClick={() => setColor(opt.hex)}
                    style={{
                      width: 30,
                      height: 30,
                      borderRadius: 8,
                      background: opt.hex,
                      border: isSelected
                        ? '2.5px solid #051235'
                        : isWhite
                          ? '1.5px solid #CBD5E1'
                          : '1px solid rgba(5, 18, 53, 0.12)',
                      boxShadow: isSelected
                        ? '0 0 0 2px rgba(100, 103, 193, 0.35)'
                        : 'none',
                      cursor: 'pointer',
                    }}
                    aria-label={opt.label}
                  />
                );
              })}
            </div>
            <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 4 }}>
              Selecionada:{' '}
              <strong>
                {STATUS_COLOR_OPTIONS.find(
                  (o) => o.hex.toUpperCase() === color.toUpperCase()
                )?.label || color}
              </strong>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1.4fr 1fr', gap: 10 }}>
            <div>
              <label style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)' }}>
                Comportamento do Relógio SLA
              </label>
              <select
                className="pm-select"
                value={slaBehavior}
                onChange={(e) => setSlaBehavior(e.target.value as SlaBehavior)}
              >
                <option value="none">none (Fila / Sem contagem)</option>
                <option value="active">active (Conta minutos úteis)</option>
                <option value="paused">paused (Pausa relógio SLA)</option>
                <option value="review">review (Teste / Homologação)</option>
                <option value="completed">completed (Finaliza SLA)</option>
              </select>
            </div>
            <div>
              <label style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)' }}>
                Limite WIP (0 = livre)
              </label>
              <input
                type="number"
                min="0"
                className="pm-input tabular-nums"
                value={wipLimit}
                onChange={(e) => setWipLimit(Number(e.target.value || 0))}
              />
            </div>
          </div>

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
              checked={requiresNote}
              onChange={(e) => setRequiresNote(e.target.checked)}
            />
            <span>
              Exigir justificativa obrigatória ao mover cards para esta etapa
            </span>
          </label>

          {editingStatus && (
            <div
              style={{
                padding: '10px 12px',
                borderRadius: 10,
                background: 'var(--surface-2)',
                border: '1px solid var(--border)',
              }}
            >
              <div style={{ fontSize: 11.5, color: 'var(--muted)', marginBottom: 8 }}>
                Eventuais cards existentes nesta etapa serão movidos automaticamente
                para a primeira coluna restante do espaço.
              </div>
              {!confirmDelete ? (
                <button
                  type="button"
                  disabled={statuses.length <= 1}
                  className="pm-btn pm-btn-sm"
                  style={{ color: '#B91C1C' }}
                  onClick={() => setConfirmDelete(true)}
                >
                  <Trash2 size={13} /> Excluir Coluna de Status
                </button>
              ) : (
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <button
                    type="button"
                    className="pm-btn pm-btn-sm"
                    onClick={() => setConfirmDelete(false)}
                  >
                    Manter Coluna
                  </button>
                  <button
                    type="button"
                    className="pm-btn pm-btn-sm"
                    style={{
                      background: '#DC4C4C',
                      borderColor: '#DC4C4C',
                      color: '#FFFFFF',
                    }}
                    onClick={handleDelete}
                  >
                    Confirmar Exclusão
                  </button>
                </div>
              )}
            </div>
          )}

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button
              type="button"
              className="pm-btn"
              onClick={() => setNewStatusModalOpen(false, null)}
            >
              Cancelar
            </button>
            <button type="submit" className="pm-btn pm-btn-primary">
              Salvar Etapa
            </button>
          </div>
        </div>
      </form>
    </dialog>
  );
};

/* ==================== 4. MODAL GESTOR NO-CODE DE PRIORIDADES DO ESPAÇO ==================== */
export const NoCodePrioritiesModal: React.FC = () => {
  const isOpen = useAppStore((s) => s.isPrioritiesModalOpen);
  const setOpen = useAppStore((s) => s.setPrioritiesModalOpen);
  const activeSpaceKey = useAppStore((s) => s.activeSpaceKey);
  const priorities = useAppStore((s) => s.schema.priorities);
  const createPriority = useAppStore((s) => s.createPriority);
  const updatePriority = useAppStore((s) => s.updatePriority);
  const reorderPriorities = useAppStore((s) => s.reorderPriorities);
  const deletePriority = useAppStore((s) => s.deletePriority);

  const dlgRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();

  const [newLabel, setNewLabel] = useState('');
  const [newColor, setNewColor] = useState('#EA580C');
  const [drafts, setDrafts] = useState<Record<string, { label: string; color: string }>>(
    {}
  );

  useEffect(() => {
    const dlg = dlgRef.current;
    if (!dlg) return;
    if (isOpen) {
      const next: Record<string, { label: string; color: string }> = {};
      priorities.forEach((p) => {
        next[p.id] = { label: p.label, color: p.color };
      });
      setDrafts(next);
      if (!dlg.open) dlg.showModal();
    } else if (dlg.open) {
      dlg.close();
    }
  }, [isOpen, priorities]);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newLabel.trim() || !activeSpaceKey) return;
    const key = newLabel
      .trim()
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '_');
    const ok = await createPriority(activeSpaceKey, {
      key,
      label: newLabel.trim(),
      color: newColor,
    });
    if (ok) {
      setNewLabel('');
    }
  };

  const handleSaveRow = async (p: PriorityDef) => {
    const d = drafts[p.id];
    if (!d || !activeSpaceKey) return;
    if (d.label.trim() && (d.label.trim() !== p.label || d.color !== p.color)) {
      await updatePriority(activeSpaceKey, p.id, {
        label: d.label.trim(),
        color: d.color,
      });
    }
  };

  const handleMove = async (idx: number, delta: -1 | 1) => {
    const targetIdx = idx + delta;
    if (targetIdx < 0 || targetIdx >= priorities.length || !activeSpaceKey) return;
    const ids = priorities.map((p) => p.id);
    const [moved] = ids.splice(idx, 1);
    ids.splice(targetIdx, 0, moved);
    await reorderPriorities(activeSpaceKey, ids);
  };

  return (
    <dialog
      ref={dlgRef}
      className="pm-dialog narrow"
      aria-labelledby={titleId}
      onClose={() => setOpen(false)}
      onClick={(e) => {
        if (e.target === dlgRef.current) setOpen(false);
      }}
    >
      <div className="pm-dialog-hd">
        <h1
          id={titleId}
          style={{
            margin: 0,
            fontSize: 14.5,
            fontWeight: 700,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 7,
          }}
        >
          <Flag size={16} color="#A5A8E8" />
          Prioridades do Espaço ({activeSpaceKey})
        </h1>
        <button
          type="button"
          className="pm-btn pm-btn-sm"
          onClick={() => setOpen(false)}
        >
          <X size={14} />
        </button>
      </div>

      <div
        className="pm-dialog-bd"
        style={{ display: 'flex', flexDirection: 'column', gap: 14 }}
      >
        <div style={{ fontSize: 12, color: 'var(--muted)' }}>
          Personalize as prioridades deste espaço. Você pode renomear, alterar cores
          ou apagar qualquer prioridade (cards existentes migram para a 1ª restante).
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {priorities.map((p, idx) => {
            const d = drafts[p.id] || { label: p.label, color: p.color };
            return (
              <div
                key={p.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '8px 10px',
                  borderRadius: 10,
                  background: 'var(--surface-2)',
                  border: '1px solid var(--border)',
                }}
              >
                <span
                  style={{
                    width: 12,
                    height: 12,
                    borderRadius: '50%',
                    background: d.color,
                    flexShrink: 0,
                  }}
                />
                <input
                  className="pm-input"
                  style={{ height: 32, flex: 1 }}
                  value={d.label}
                  onChange={(e) =>
                    setDrafts((prev) => ({
                      ...prev,
                      [p.id]: { ...d, label: e.target.value },
                    }))
                  }
                  onBlur={() => handleSaveRow(p)}
                />
                <select
                  className="pm-select"
                  style={{ width: 124, height: 32, padding: '2px 6px', fontSize: 11.5 }}
                  value={d.color.toUpperCase()}
                  onChange={async (e) => {
                    const nextHex = e.target.value;
                    setDrafts((prev) => ({
                      ...prev,
                      [p.id]: { ...d, color: nextHex },
                    }));
                    if (activeSpaceKey) {
                      await updatePriority(activeSpaceKey, p.id, {
                        label: d.label.trim() || p.label,
                        color: nextHex,
                      });
                    }
                  }}
                >
                  {PRIORITY_COLOR_OPTIONS.map((c) => (
                    <option key={c.hex} value={c.hex.toUpperCase()}>
                      {c.label}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={idx === 0}
                  className="pm-btn pm-btn-icon pm-btn-sm"
                  style={{ width: 28 }}
                  title="Subir prioridade"
                  onClick={() => handleMove(idx, -1)}
                >
                  <ArrowUp size={12} />
                </button>
                <button
                  type="button"
                  disabled={idx === priorities.length - 1}
                  className="pm-btn pm-btn-icon pm-btn-sm"
                  style={{ width: 28 }}
                  title="Descer prioridade"
                  onClick={() => handleMove(idx, 1)}
                >
                  <ArrowDown size={12} />
                </button>
                <button
                  type="button"
                  disabled={priorities.length <= 1}
                  className="pm-btn pm-btn-icon pm-btn-sm"
                  style={{
                    width: 28,
                    color: priorities.length <= 1 ? 'var(--muted)' : '#B91C1C',
                  }}
                  title="Excluir prioridade"
                  onClick={() => {
                    if (activeSpaceKey) {
                      deletePriority(activeSpaceKey, p.id);
                    }
                  }}
                >
                  <Trash2 size={13} />
                </button>
              </div>
            );
          })}
        </div>

        <form
          onSubmit={handleAdd}
          style={{
            paddingTop: 12,
            borderTop: '1px solid var(--border)',
            display: 'grid',
            gridTemplateColumns: '1fr 135px auto',
            gap: 8,
            alignItems: 'end',
          }}
        >
          <div>
            <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)' }}>
              Nova Prioridade
            </label>
            <input
              required
              className="pm-input"
              placeholder="Ex.: Urgente Diretoria"
              value={newLabel}
              onChange={(e) => setNewLabel(e.target.value)}
            />
          </div>
          <div>
            <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)' }}>
              Cor
            </label>
            <select
              className="pm-select"
              value={newColor}
              onChange={(e) => setNewColor(e.target.value)}
            >
              {PRIORITY_COLOR_OPTIONS.map((c) => (
                <option key={c.hex} value={c.hex}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>
          <button type="submit" className="pm-btn pm-btn-primary">
            <Plus size={14} /> Criar
          </button>
        </form>
      </div>
    </dialog>
  );
};

/* ==================== 5. MODAL NOVO CAMPO / COLUNA NO-CODE ==================== */
export const NoCodeFieldModal: React.FC = () => {
  const isOpen = useAppStore((s) => s.isNewFieldModalOpen);
  const setNewFieldModalOpen = useAppStore((s) => s.setNewFieldModalOpen);
  const createNoCodeField = useAppStore((s) => s.createNoCodeField);

  const dlgRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const [label, setLabel] = useState('');
  const [fieldType, setFieldType] = useState<CustomFieldType>('text');
  const [optionsCsv, setOptionsCsv] = useState('Baixo, Médio, Alto');
  const [showInGrid, setShowInGrid] = useState(true);
  const [showInTicket, setShowInTicket] = useState(true);

  useEffect(() => {
    const dlg = dlgRef.current;
    if (!dlg) return;
    if (isOpen) {
      setLabel('');
      setFieldType('text');
      if (!dlg.open) dlg.showModal();
    } else if (dlg.open) {
      dlg.close();
    }
  }, [isOpen]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!label.trim()) return;
    const fieldKey = label
      .trim()
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '_');

    const opts =
      fieldType === 'enum'
        ? optionsCsv
            .split(',')
            .map((x) => x.trim())
            .filter(Boolean)
        : [];

    const ok = await createNoCodeField({
      label: label.trim(),
      field_key: fieldKey,
      field_type: fieldType,
      required: false,
      options: opts,
      show_in_grid: showInGrid,
      show_in_ticket: showInTicket,
    });
    if (ok) setNewFieldModalOpen(false);
  };

  return (
    <dialog
      ref={dlgRef}
      className="pm-dialog narrow"
      aria-labelledby={titleId}
      onClose={() => setNewFieldModalOpen(false)}
      onClick={(e) => {
        if (e.target === dlgRef.current) setNewFieldModalOpen(false);
      }}
    >
      <div className="pm-dialog-hd">
        <h1
          id={titleId}
          style={{
            margin: 0,
            fontSize: 14.5,
            fontWeight: 700,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 7,
          }}
        >
          <Plus size={16} color="#A5A8E8" />
          Nova Coluna / Campo Customizado (No-Code)
        </h1>
        <button
          type="button"
          className="pm-btn pm-btn-sm"
          onClick={() => setNewFieldModalOpen(false)}
        >
          <X size={14} />
        </button>
      </div>

      <form onSubmit={handleSave} className="pm-dialog-bd">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div>
            <label style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)' }}>
              Nome da Coluna / Campo *
            </label>
            <input
              required
              autoFocus
              maxLength={255}
              className="pm-input"
              placeholder="Ex.: Centro de Custo, Squad, Risco LGPD..."
              value={label}
              onChange={(e) => setLabel(e.target.value)}
            />
          </div>

          <div>
            <label style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)' }}>
              Tipo de Dado
            </label>
            <select
              className="pm-select"
              value={fieldType}
              onChange={(e) => setFieldType(e.target.value as CustomFieldType)}
            >
              <option value="text">Texto livre (text)</option>
              <option value="number">Numérico (number)</option>
              <option value="enum">Lista de Opções (enum)</option>
              <option value="date">Data (date)</option>
              <option value="boolean">Caixa de Seleção (boolean)</option>
            </select>
          </div>

          {fieldType === 'enum' && (
            <div>
              <label style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)' }}>
                Opções separadas por vírgula
              </label>
              <input
                className="pm-input"
                value={optionsCsv}
                onChange={(e) => setOptionsCsv(e.target.value)}
              />
            </div>
          )}

          <div style={{ display: 'flex', gap: 16 }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5 }}>
              <input
                type="checkbox"
                checked={showInGrid}
                onChange={(e) => setShowInGrid(e.target.checked)}
              />
              Exibir como coluna na Grid
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5 }}>
              <input
                type="checkbox"
                checked={showInTicket}
                onChange={(e) => setShowInTicket(e.target.checked)}
              />
              Exibir no Ticket Studio
            </label>
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button
              type="button"
              className="pm-btn"
              onClick={() => setNewFieldModalOpen(false)}
            >
              Cancelar
            </button>
            <button type="submit" className="pm-btn pm-btn-primary">
              Criar Campo No-Code
            </button>
          </div>
        </div>
      </form>
    </dialog>
  );
};

/* ==================== 6. MODAL CRIAR NOVO ESPAÇO (EXCLUSIVO MAIN ADMIN) ==================== */
export const CreateSpaceModal: React.FC = () => {
  const isOpen = useAppStore((s) => s.isCreateSpaceModalOpen);
  const setOpen = useAppStore((s) => s.setCreateSpaceModalOpen);
  const createSpace = useAppStore((s) => s.createSpace);
  const currentUser = useAppStore((s) => s.currentUser);
  const usersDirectory = useAppStore((s) => s.usersDirectory);

  const dlgRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();

  const [name, setName] = useState('');
  const [spaceKey, setSpaceKey] = useState('');
  const [keyManuallyEdited, setKeyManuallyEdited] = useState(false);
  const [description, setDescription] = useState('');
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<'space_admin' | 'editor' | 'user'>('editor');
  const [extraMembers, setExtraMembers] = useState<
    { email: string; name?: string; space_role: 'space_admin' | 'editor' | 'user' }[]
  >([]);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const dlg = dlgRef.current;
    if (!dlg) return;
    if (isOpen) {
      setName('');
      setSpaceKey('');
      setKeyManuallyEdited(false);
      setDescription('');
      setInviteEmail('');
      setInviteRole('editor');
      setExtraMembers([]);
      if (!dlg.open) dlg.showModal();
    } else if (dlg.open) {
      dlg.close();
    }
  }, [isOpen]);

  const handleNameChange = (val: string) => {
    setName(val);
    if (!keyManuallyEdited) {
      const clean = val
        .trim()
        .toUpperCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^A-Z0-9]+/g, '');
      setSpaceKey(clean.slice(0, 4));
    }
  };

  const handleAddExtraPerson = () => {
    const em = inviteEmail.trim().toLowerCase();
    if (!em || !em.includes('@')) return;
    if (em === (currentUser.email || '').toLowerCase()) return;
    if (extraMembers.some((m) => m.email === em)) return;
    const found = usersDirectory.find((u) => u.email.toLowerCase() === em);
    setExtraMembers((prev) => [
      ...prev,
      { email: em, name: found?.name, space_role: inviteRole },
    ]);
    setInviteEmail('');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !spaceKey.trim()) return;
    setSubmitting(true);
    await createSpace({
      key: spaceKey.trim().toUpperCase(),
      name: name.trim(),
      description: description.trim() || undefined,
      extra_members: extraMembers.length > 0 ? extraMembers : undefined,
    });
    setSubmitting(false);
  };

  return (
    <dialog
      ref={dlgRef}
      className="pm-dialog narrow"
      aria-labelledby={titleId}
      onClose={() => setOpen(false)}
      onClick={(e) => {
        if (e.target === dlgRef.current) setOpen(false);
      }}
    >
      <div className="pm-dialog-hd">
        <h1
          id={titleId}
          style={{
            margin: 0,
            fontSize: 14.5,
            fontWeight: 700,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 7,
          }}
        >
          <FolderPlus size={17} color="#A5A8E8" />
          Criar Novo Espaço Isolado (Main Admin)
        </h1>
        <button
          type="button"
          className="pm-btn pm-btn-sm"
          onClick={() => setOpen(false)}
        >
          <X size={14} />
        </button>
      </div>

      <form onSubmit={handleSubmit} className="pm-dialog-bd">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div
            style={{
              padding: '10px 13px',
              borderRadius: 10,
              background: '#EEF0FA',
              border: '1px solid #D8DCF2',
              color: '#051235',
              fontSize: 12,
              lineHeight: 1.45,
            }}
          >
            Você (<strong>{currentUser.name || currentUser.email}</strong>) será automaticamente o{' '}
            <strong>Owner / Admin</strong> deste espaço com os <strong>7 Status</strong> e{' '}
            <strong>3 Prioridades padrão</strong>. Se desejar, adicione mais pessoas abaixo.
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 125px',
              gap: 10,
              alignItems: 'end',
            }}
          >
            <div>
              <label style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)' }}>
                Nome do Espaço *
              </label>
              <input
                required
                autoFocus
                className="pm-input"
                placeholder="Ex.: Comercial, Financeiro..."
                value={name}
                onChange={(e) => handleNameChange(e.target.value)}
              />
            </div>
            <div>
              <label style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)' }}>
                Sigla / Chave *
              </label>
              <input
                required
                maxLength={10}
                className="pm-input tabular-nums"
                style={{ fontWeight: 800, textTransform: 'uppercase' }}
                placeholder="COM"
                value={spaceKey}
                onChange={(e) => {
                  setKeyManuallyEdited(true);
                  setSpaceKey(
                    e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '')
                  );
                }}
              />
            </div>
          </div>

          <div>
            <label style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)' }}>
              Descrição (opcional)
            </label>
            <input
              className="pm-input"
              placeholder="Ex.: Pipeline comercial, contratos e expansão"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>

          <div>
            <label
              style={{
                display: 'block',
                fontSize: 11.5,
                fontWeight: 700,
                color: 'var(--muted)',
                marginBottom: 4,
              }}
            >
              Adicionar mais pessoas ao espaço (opcional)
            </label>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: '1fr 135px auto',
                gap: 8,
                alignItems: 'center',
              }}
            >
              <input
                type="email"
                list="create-space-users-list"
                className="pm-input"
                placeholder="nome ou e-mail @grupopermaneo.com.br"
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddExtraPerson();
                  }
                }}
              />
              <datalist id="create-space-users-list">
                {usersDirectory.map((u) => (
                  <option key={u.id} value={u.email}>
                    {u.name}
                  </option>
                ))}
              </datalist>
              <select
                className="pm-input"
                value={inviteRole}
                onChange={(e) =>
                  setInviteRole(e.target.value as 'space_admin' | 'editor' | 'user')
                }
              >
                <option value="editor">Editor</option>
                <option value="user">User</option>
                <option value="space_admin">Co-Owner</option>
              </select>
              <button
                type="button"
                className="pm-btn pm-btn-sm"
                onClick={handleAddExtraPerson}
              >
                + Incluir
              </button>
            </div>

            {extraMembers.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
                {extraMembers.map((m) => (
                  <span
                    key={m.email}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '3px 9px',
                      borderRadius: 999,
                      background: 'var(--bg-deep)',
                      border: '1px solid var(--border)',
                      fontSize: 11.5,
                      fontWeight: 600,
                    }}
                  >
                    <span>
                      {m.name || m.email} ({m.space_role})
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setExtraMembers((prev) =>
                          prev.filter((x) => x.email !== m.email)
                        )
                      }
                      style={{
                        border: 0,
                        background: 'transparent',
                        cursor: 'pointer',
                        padding: 0,
                        color: 'var(--muted)',
                        fontWeight: 800,
                      }}
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>

          <div
            style={{
              display: 'flex',
              justifyContent: 'flex-end',
              gap: 8,
              marginTop: 4,
            }}
          >
            <button
              type="button"
              className="pm-btn"
              onClick={() => setOpen(false)}
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="pm-btn pm-btn-primary"
            >
              {submitting ? 'Criando Espaço...' : 'Criar Espaço'}
            </button>
          </div>
        </div>
      </form>
    </dialog>
  );
};

/* ==================== 7. PAINEL + MODAL DE AUTENTICAÇÃO GOOGLE CORPORATIVA ==================== */
const QUICK_CORP_ACCOUNTS: { email: string; name: string; tag: string }[] = [
  {
    email: 'vinicius.pinheiro@grupopermaneo.com.br',
    name: 'Vinicius Pinheiro',
    tag: 'Main Admin',
  },
  {
    email: 'guilherme.pandur@grupopermaneo.com.br',
    name: 'Guilherme Pandur',
    tag: 'Main Admin',
  },
  {
    email: 'larissa.andrade@grupopermaneo.com.br',
    name: 'Larissa Andrade',
    tag: 'Comercial',
  },
  {
    email: 'victoria.vasconcelos@grupopermaneo.com.br',
    name: 'Victoria Vasconcelos',
    tag: 'Comercial',
  },
  {
    email: 'yuri.nogueira@grupopermaneo.com.br',
    name: 'Yuri Nogueira',
    tag: 'Dados & IA',
  },
];

export const GoogleWorkspaceAuthPanel: React.FC<{
  onSuccess?: () => void;
  showCancel?: boolean;
  onCancel?: () => void;
}> = ({ onSuccess, showCancel, onCancel }) => {
  const googleClientId = useAppStore((s) => s.googleClientId);
  const authMode = useAppStore((s) => s.authMode);
  const loginWithGoogle = useAppStore((s) => s.loginWithGoogle);

  const gsiBtnRef = useRef<HTMLDivElement | null>(null);
  const onSuccessRef = useRef(onSuccess);
  onSuccessRef.current = onSuccess;
  const [gsiReady, setGsiReady] = useState(false);
  const [email, setEmail] = useState('vinicius.pinheiro@grupopermaneo.com.br');
  const [name, setName] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Carrega Google Identity Services oficial quando googleClientId estiver configurado
  useEffect(() => {
    if (!googleClientId || typeof document === 'undefined') return;
    let cancelled = false;
    let rendered = false;

    const initGsi = () => {
      if (cancelled || rendered || !window.google?.accounts?.id || !gsiBtnRef.current) return;
      rendered = true;
      window.google.accounts.id.initialize({
        client_id: googleClientId,
        callback: async (resp) => {
          if (resp.credential) {
            setSubmitting(true);
            const ok = await loginWithGoogle({ credential: resp.credential });
            setSubmitting(false);
            if (ok) onSuccessRef.current?.();
          }
        },
      });
      gsiBtnRef.current.innerHTML = '';
      const maxBtnWidth = Math.min(
        320,
        Math.max(240, (gsiBtnRef.current.parentElement?.clientWidth || 320) - 24)
      );
      window.google.accounts.id.renderButton(gsiBtnRef.current, {
        theme: 'outline',
        size: 'large',
        text: 'signin_with',
        shape: 'pill',
        width: maxBtnWidth,
      });
      setGsiReady(true);
    };

    initGsi();
    const timer = window.setInterval(() => {
      if (window.google?.accounts?.id) {
        initGsi();
        window.clearInterval(timer);
      }
    }, 150);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [googleClientId, loginWithGoogle]);

  const handleSimulatedCorpLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim()) return;
    setSubmitting(true);
    const ok = await loginWithGoogle({
      email: email.trim().toLowerCase(),
      name: name.trim() || undefined,
    });
    setSubmitting(false);
    if (ok) onSuccess?.();
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {googleClientId && (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 10,
            padding: '14px 12px',
            borderRadius: 12,
            background: 'var(--surface-elevated)',
            border: '1px solid var(--border)',
          }}
        >
          <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text)' }}>
            SSO Oficial Google Workspace (@grupopermaneo.com.br)
          </div>
          <div ref={gsiBtnRef} style={{ minHeight: 44 }} />
          {!gsiReady && (
            <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>
              Carregando botão oficial do Google...
            </div>
          )}
        </div>
      )}

      {!googleClientId && authMode !== 'production' && (
        <form
          onSubmit={handleSimulatedCorpLogin}
          style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 7,
              fontSize: 12.5,
              fontWeight: 700,
              color: 'var(--text)',
            }}
          >
            <ShieldCheck size={15} color="#6467C1" />
            Entrar com Conta Google Corporativa (<code>@grupopermaneo.com.br</code>)
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {QUICK_CORP_ACCOUNTS.map((acc) => {
              const active = email.toLowerCase() === acc.email.toLowerCase();
              return (
                <button
                  key={acc.email}
                  type="button"
                  onClick={() => {
                    setEmail(acc.email);
                    setName(acc.name);
                  }}
                  style={{
                    border: active
                      ? '1px solid #6467C1'
                      : '1px solid var(--border)',
                    background: active ? '#EEF0FA' : 'var(--surface-2)',
                    color: active ? '#051235' : 'var(--muted)',
                    borderRadius: 999,
                    padding: '4px 10px',
                    fontSize: 11,
                    fontWeight: 600,
                    cursor: 'pointer',
                    fontFamily: 'inherit',
                  }}
                >
                  {acc.name} · <span style={{ opacity: 0.8 }}>{acc.tag}</span>
                </button>
              );
            })}
          </div>

          <div>
            <label style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)' }}>
              E-mail Corporativo Google Workspace *
            </label>
            <input
              required
              type="email"
              autoComplete="email"
              className="pm-input"
              placeholder="nome@grupopermaneo.com.br"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>

          <div>
            <label style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--muted)' }}>
              Nome de Exibição (opcional para primeiro acesso)
            </label>
            <input
              type="text"
              autoComplete="name"
              className="pm-input"
              placeholder="Ex.: Larissa"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>

          <div
            style={{
              display: 'flex',
              justifyContent: 'flex-end',
              gap: 8,
              marginTop: 4,
            }}
          >
            {showCancel && (
              <button type="button" className="pm-btn" onClick={onCancel}>
                Fechar
              </button>
            )}
            <button
              type="submit"
              disabled={submitting}
              className="pm-btn pm-btn-primary"
              style={{ flex: showCancel ? undefined : 1, height: 38 }}
            >
              {submitting
                ? 'Conectando Google Workspace...'
                : 'Continuar com Google Workspace'}
            </button>
          </div>
        </form>
      )}
    </div>
  );
};

export const LoginModal: React.FC = () => {
  const isOpen = useAppStore((s) => s.isLoginModalOpen);
  const setLoginModalOpen = useAppStore((s) => s.setLoginModalOpen);

  const dlgRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();

  useEffect(() => {
    const dlg = dlgRef.current;
    if (!dlg) return;
    if (isOpen) {
      if (!dlg.open) dlg.showModal();
    } else if (dlg.open) {
      dlg.close();
    }
  }, [isOpen]);

  return (
    <dialog
      ref={dlgRef}
      className="pm-dialog narrow"
      aria-labelledby={titleId}
      onClose={() => setLoginModalOpen(false)}
      onClick={(e) => {
        if (e.target === dlgRef.current) setLoginModalOpen(false);
      }}
    >
      <div className="pm-dialog-hd">
        <h1
          id={titleId}
          style={{
            margin: 0,
            fontSize: 14.5,
            fontWeight: 700,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 7,
          }}
        >
          <KeyRound size={16} color="#A5A8E8" />
          Conta Google Corporativa · Grupo Permaneo
        </h1>
        <button
          type="button"
          className="pm-btn pm-btn-sm"
          onClick={() => setLoginModalOpen(false)}
        >
          <X size={14} />
        </button>
      </div>

      <div className="pm-dialog-bd">
        <GoogleWorkspaceAuthPanel
          showCancel
          onCancel={() => setLoginModalOpen(false)}
          onSuccess={() => setLoginModalOpen(false)}
        />
      </div>
    </dialog>
  );
};
