import React, { useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Columns3,
  Flag,
  GitBranch,
  Plus,
  Settings,
  Shield,
  Sliders,
  Trash2,
  UserPlus,
  Users,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import type {
  CustomFieldType,
  SlaBehavior,
  SpaceMember,
  SpaceRole,
  User,
} from '../types/contract';
import {
  canCustomizeSpaceRole,
  canManageMembersRole,
  getAvatarColor,
  getSpaceRoleBadge,
  resolveEffectiveSpaceRole,
} from '../utils/format';

type SpaceSettingsTab = 'workflow' | 'fields' | 'members';

const SLA_BEHAVIOR_LABELS: Record<SlaBehavior, string> = {
  none: 'Não iniciado (Backlog)',
  active: 'Em andamento (Conta SLA)',
  review: 'Validação / Homologação (Conta SLA)',
  paused: 'Bloqueado / Standby (Pausa SLA)',
  completed: 'Concluído (Encerra SLA)',
};

export const SpaceSettingsView: React.FC = () => {
  const currentUser = useAppStore((s) => s.currentUser);
  const spaces = useAppStore((s) => s.spaces);
  const activeSpaceKey = useAppStore((s) => s.activeSpaceKey);
  const schema = useAppStore((s) => s.schema);
  const usersDirectory = useAppStore((s) => s.usersDirectory);

  const createNoCodeStatus = useAppStore((s) => s.createNoCodeStatus);
  const updateNoCodeStatus = useAppStore((s) => s.updateNoCodeStatus);
  const reorderNoCodeStatuses = useAppStore((s) => s.reorderNoCodeStatuses);
  const deleteStatus = useAppStore((s) => s.deleteStatus);
  const updateSpaceWorkflow = useAppStore((s) => s.updateSpaceWorkflow);

  const createPriority = useAppStore((s) => s.createPriority);
  const deletePriority = useAppStore((s) => s.deletePriority);
  const createNoCodeField = useAppStore((s) => s.createNoCodeField);
  const deleteCustomField = useAppStore((s) => s.deleteCustomField);

  const getSpaceMembers = useAppStore((s) => s.getSpaceMembers);
  const addSpaceMember = useAppStore((s) => s.addSpaceMember);
  const updateSpaceMember = useAppStore((s) => s.updateSpaceMember);
  const removeSpaceMember = useAppStore((s) => s.removeSpaceMember);

  const effectiveRole = resolveEffectiveSpaceRole(
    currentUser,
    schema,
    spaces,
    activeSpaceKey
  );
  const canEditSpace = canCustomizeSpaceRole(effectiveRole);
  const canManageMembers = canManageMembersRole(effectiveRole);

  const [tab, setTab] = useState<SpaceSettingsTab>('workflow');

  // Form: Nova Coluna Kanban
  const [newColLabel, setNewColLabel] = useState('');
  const [newColColor, setNewColColor] = useState('#3B82F6');
  const [newColBehavior, setNewColBehavior] = useState<SlaBehavior>('active');
  const [newColWip, setNewColWip] = useState('0');
  const [savingCol, setSavingCol] = useState(false);

  // Regras de Workflow
  const [reqAssignee, setReqAssignee] = useState(
    Boolean(schema.workflow?.require_assignee_on_active)
  );
  const [reqBlockedNote, setReqBlockedNote] = useState(
    schema.workflow?.require_note_on_blocked ?? true
  );
  const [enforceWip, setEnforceWip] = useState(
    Boolean(schema.workflow?.enforce_wip_limit)
  );
  const [savingWf, setSavingWf] = useState(false);

  // Form: Prioridade + Coluna do Grid
  const [newPrioLabel, setNewPrioLabel] = useState('');
  const [newPrioColor, setNewPrioColor] = useState('#EA580C');
  const [newFieldLabel, setNewFieldLabel] = useState('');
  const [newFieldType, setNewFieldType] = useState<CustomFieldType>('text');
  const [newFieldOptions, setNewFieldOptions] = useState('');

  // Membros do Espaço
  const [members, setMembers] = useState<SpaceMember[]>([]);
  const [mainAdmins, setMainAdmins] = useState<User[]>([]);
  const [loadingMembers, setLoadingMembers] = useState(false);
  const [memberEmail, setMemberEmail] = useState('');
  const [memberRole, setMemberRole] = useState<'space_admin' | 'editor' | 'user'>('editor');

  useEffect(() => {
    setReqAssignee(Boolean(schema.workflow?.require_assignee_on_active));
    setReqBlockedNote(schema.workflow?.require_note_on_blocked ?? true);
    setEnforceWip(Boolean(schema.workflow?.enforce_wip_limit));
  }, [schema.workflow, activeSpaceKey]);

  const loadMembers = async () => {
    if (!activeSpaceKey) return;
    setLoadingMembers(true);
    try {
      const res = await getSpaceMembers(activeSpaceKey);
      setMembers(res.members);
      setMainAdmins(res.main_admins);
    } finally {
      setLoadingMembers(false);
    }
  };

  useEffect(() => {
    if (!canManageMembers && tab === 'members') {
      setTab('workflow');
      return;
    }
    if (tab === 'members' && canManageMembers) {
      void loadMembers();
    }
  }, [tab, activeSpaceKey, canManageMembers]);

  const handleCreateColumn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newColLabel.trim() || !canEditSpace) return;
    setSavingCol(true);
    try {
      const slugKey = newColLabel
        .trim()
        .toUpperCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^A-Z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '') || `COL_${Date.now()}`;
      await createNoCodeStatus({
        key: slugKey,
        label: newColLabel.trim(),
        color: newColColor,
        sla_behavior: newColBehavior,
        wip_limit: Math.max(0, Number(newColWip) || 0),
        requires_note: newColBehavior === 'paused',
      });
      setNewColLabel('');
      setNewColWip('0');
    } finally {
      setSavingCol(false);
    }
  };

  const handleMoveStatus = async (index: number, dir: -1 | 1) => {
    const target = index + dir;
    if (target < 0 || target >= schema.statuses.length) return;
    const ids = schema.statuses.map((s) => s.id);
    const [moved] = ids.splice(index, 1);
    ids.splice(target, 0, moved);
    await reorderNoCodeStatuses(ids);
  };

  const handleSaveWorkflow = async () => {
    if (!activeSpaceKey || !canEditSpace) return;
    setSavingWf(true);
    try {
      await updateSpaceWorkflow(activeSpaceKey, {
        require_assignee_on_active: reqAssignee,
        require_note_on_blocked: reqBlockedNote,
        enforce_wip_limit: enforceWip,
      });
    } finally {
      setSavingWf(false);
    }
  };

  const handleCreatePriority = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPrioLabel.trim() || !canEditSpace || !activeSpaceKey) return;
    await createPriority(activeSpaceKey, {
      label: newPrioLabel.trim(),
      color: newPrioColor,
    });
    setNewPrioLabel('');
  };

  const handleCreateGridColumn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newFieldLabel.trim() || !canEditSpace) return;
    const opts =
      newFieldType === 'enum'
        ? newFieldOptions
            .split(',')
            .map((x) => x.trim())
            .filter(Boolean)
        : [];
    const fieldKey =
      newFieldLabel
        .trim()
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '') || `col_${Date.now()}`;
    await createNoCodeField({
      field_key: fieldKey,
      label: newFieldLabel.trim(),
      field_type: newFieldType,
      required: false,
      options: opts,
      show_in_grid: true,
      show_in_ticket: true,
    });
    setNewFieldLabel('');
    setNewFieldOptions('');
  };

  const handleAddMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!memberEmail.trim() || !canManageMembers || !activeSpaceKey) return;
    const matched = usersDirectory.find(
      (u) => u.email.toLowerCase() === memberEmail.trim().toLowerCase()
    );
    const ok = await addSpaceMember(activeSpaceKey, {
      email: memberEmail.trim(),
      name: matched?.name,
      space_role: memberRole,
    });
    if (ok) {
      setMemberEmail('');
      await loadMembers();
    }
  };

  return (
    <div style={{ padding: '16px 20px 32px', maxWidth: 1120, margin: '0 auto' }}>
      {/* Cabeçalho dedicado do Espaço (claramente separado do Painel Admin) */}
      <div
        className="pm-card"
        style={{
          padding: '14px 18px',
          marginBottom: 14,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <div
            style={{
              width: 38,
              height: 38,
              borderRadius: 10,
              background: '#EEF0FA',
              color: '#3A4183',
              border: '1px solid #D8DCF2',
              display: 'grid',
              placeItems: 'center',
            }}
          >
            <Settings size={18} />
          </div>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <h2 style={{ margin: 0, fontSize: 16, fontWeight: 800 }}>
                Configuração do Espaço · {schema.space.name || activeSpaceKey}
              </h2>
              <span className="pm-space-key-badge">{activeSpaceKey}</span>
            </div>
            <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 2 }}>
              Personalize colunas, regras de workflow, campos do Grid e membros deste espaço (independente do Painel Admin global).
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <button
            type="button"
            className={`pm-btn pm-btn-sm ${tab === 'workflow' ? 'pm-btn-primary' : ''}`}
            onClick={() => setTab('workflow')}
          >
            <GitBranch size={14} />
            <span>Workflow & Colunas</span>
          </button>
          <button
            type="button"
            className={`pm-btn pm-btn-sm ${tab === 'fields' ? 'pm-btn-primary' : ''}`}
            onClick={() => setTab('fields')}
          >
            <Sliders size={14} />
            <span>Prioridades & Colunas Grid</span>
          </button>
          {canManageMembers && (
            <button
              type="button"
              className={`pm-btn pm-btn-sm ${tab === 'members' ? 'pm-btn-primary' : ''}`}
              onClick={() => setTab('members')}
            >
              <Users size={14} />
              <span>Membros do Espaço</span>
            </button>
          )}
        </div>
      </div>

      {!canEditSpace && (
        <div
          className="pm-card"
          style={{
            padding: '12px 16px',
            marginBottom: 14,
            background: '#FEF3C7',
            borderColor: '#FDE68A',
            color: '#92400E',
            fontSize: 12.5,
            fontWeight: 600,
          }}
        >
          Você possui acesso de leitura (`User`) neste espaço. Apenas Editores, Admins do Espaço ou Main Admins podem alterar colunas e workflow.
        </div>
      )}

      {tab === 'workflow' && (
        <div style={{ display: 'grid', gridTemplateColumns: '1.45fr 1fr', gap: 14, alignItems: 'start' }}>
          {/* Colunas do Kanban / Etapas do Workflow */}
          <div className="pm-card" style={{ padding: 16 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Columns3 size={16} color="#6467C1" />
                <h3 style={{ margin: 0, fontSize: 14, fontWeight: 700 }}>
                  Colunas do Quadro & Etapas ({schema.statuses.length})
                </h3>
              </div>
            </div>

            {canEditSpace && (
              <form
                onSubmit={handleCreateColumn}
                style={{
                  display: 'grid',
                  gridTemplateColumns: '1.4fr 1.2fr 68px 54px auto',
                  gap: 8,
                  alignItems: 'end',
                  padding: 10,
                  borderRadius: 10,
                  background: 'var(--bg-deep)',
                  border: '1px solid var(--border)',
                  marginBottom: 12,
                }}
              >
                <div>
                  <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)' }}>
                    Nova Coluna *
                  </label>
                  <input
                    required
                    className="pm-input"
                    style={{ height: 32, fontSize: 12 }}
                    placeholder="Ex.: Code Review"
                    value={newColLabel}
                    onChange={(e) => setNewColLabel(e.target.value)}
                  />
                </div>
                <div>
                  <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)' }}>
                    Categoria SLA
                  </label>
                  <select
                    className="pm-input"
                    style={{ height: 34, fontSize: 12 }}
                    value={newColBehavior}
                    onChange={(e) => setNewColBehavior(e.target.value as SlaBehavior)}
                  >
                    {Object.entries(SLA_BEHAVIOR_LABELS).map(([k, lbl]) => (
                      <option key={k} value={k}>
                        {lbl}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)' }}>
                    WIP Max
                  </label>
                  <input
                    type="number"
                    min={0}
                    className="pm-input"
                    style={{ height: 32, fontSize: 12 }}
                    value={newColWip}
                    onChange={(e) => setNewColWip(e.target.value)}
                  />
                </div>
                <div>
                  <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)' }}>
                    Cor
                  </label>
                  <input
                    type="color"
                    value={newColColor}
                    onChange={(e) => setNewColColor(e.target.value)}
                    style={{
                      width: '100%',
                      height: 32,
                      padding: 2,
                      borderRadius: 8,
                      border: '1px solid var(--border)',
                      background: 'var(--surface)',
                      cursor: 'pointer',
                    }}
                  />
                </div>
                <button
                  type="submit"
                  disabled={savingCol}
                  className="pm-btn pm-btn-primary pm-btn-sm"
                  style={{ height: 32 }}
                >
                  <Plus size={14} />
                  <span>Adicionar</span>
                </button>
              </form>
            )}

            <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
              {schema.statuses.map((st, idx) => (
                <div
                  key={st.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    padding: '8px 10px',
                    borderRadius: 9,
                    border: '1px solid var(--border)',
                    background: 'var(--surface)',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0, flex: 1 }}>
                    <span
                      style={{
                        width: 12,
                        height: 12,
                        borderRadius: '50%',
                        background: st.color,
                        border: '1px solid rgba(5,18,53,0.18)',
                        flexShrink: 0,
                      }}
                    />
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 13, fontWeight: 700 }}>
                        {st.label}{' '}
                        <span style={{ fontSize: 11, fontWeight: 500, color: 'var(--muted)' }}>
                          ({st.key})
                        </span>
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                        {SLA_BEHAVIOR_LABELS[st.sla_behavior]} · WIP:{' '}
                        {st.wip_limit > 0 ? st.wip_limit : 'Ilimitado'}
                      </div>
                    </div>
                  </div>

                  {canEditSpace && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                      <button
                        type="button"
                        className="pm-btn pm-btn-icon pm-btn-xs"
                        disabled={idx === 0}
                        onClick={() => void handleMoveStatus(idx, -1)}
                        title="Mover coluna para cima/esquerda"
                      >
                        <ArrowUp size={13} />
                      </button>
                      <button
                        type="button"
                        className="pm-btn pm-btn-icon pm-btn-xs"
                        disabled={idx === schema.statuses.length - 1}
                        onClick={() => void handleMoveStatus(idx, 1)}
                        title="Mover coluna para baixo/direita"
                      >
                        <ArrowDown size={13} />
                      </button>
                      <button
                        type="button"
                        className="pm-btn pm-btn-icon pm-btn-xs"
                        title="Alternar limite WIP (+5)"
                        onClick={() =>
                          void updateNoCodeStatus(st.id, {
                            wip_limit: st.wip_limit === 0 ? 5 : 0,
                          })
                        }
                      >
                        <span style={{ fontSize: 10, fontWeight: 700 }}>WIP</span>
                      </button>
                      <button
                        type="button"
                        className="pm-btn pm-btn-icon pm-btn-xs"
                        style={{ color: '#DC4C4C' }}
                        disabled={schema.statuses.length <= 1}
                        onClick={() => void deleteStatus(activeSpaceKey, st.id)}
                        title="Excluir coluna"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* Regras de Workflow do Espaço */}
          <div className="pm-card" style={{ padding: 16 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
              <CheckCircle2 size={16} color="#22A06B" />
              <h3 style={{ margin: 0, fontSize: 14, fontWeight: 700 }}>
                Regras de Transição & Workflow
              </h3>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <label
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 9,
                  padding: 10,
                  borderRadius: 9,
                  border: '1px solid var(--border)',
                  cursor: canEditSpace ? 'pointer' : 'default',
                }}
              >
                <input
                  type="checkbox"
                  disabled={!canEditSpace}
                  checked={reqAssignee}
                  onChange={(e) => setReqAssignee(e.target.checked)}
                  style={{ marginTop: 2 }}
                />
                <div>
                  <div style={{ fontSize: 12.5, fontWeight: 700 }}>
                    Exigir responsável ao iniciar atividade
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                    Impede mover cards sem responsável para etapas ativas ou de homologação.
                  </div>
                </div>
              </label>

              <label
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 9,
                  padding: 10,
                  borderRadius: 9,
                  border: '1px solid var(--border)',
                  cursor: canEditSpace ? 'pointer' : 'default',
                }}
              >
                <input
                  type="checkbox"
                  disabled={!canEditSpace}
                  checked={reqBlockedNote}
                  onChange={(e) => setReqBlockedNote(e.target.checked)}
                  style={{ marginTop: 2 }}
                />
                <div>
                  <div style={{ fontSize: 12.5, fontWeight: 700 }}>
                    Exigir motivo obrigatório ao bloquear (Block/Standby)
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                    Abre o modal de justificativa para auditoria de SLA pausado.
                  </div>
                </div>
              </label>

              <label
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 9,
                  padding: 10,
                  borderRadius: 9,
                  border: '1px solid var(--border)',
                  cursor: canEditSpace ? 'pointer' : 'default',
                }}
              >
                <input
                  type="checkbox"
                  disabled={!canEditSpace}
                  checked={enforceWip}
                  onChange={(e) => setEnforceWip(e.target.checked)}
                  style={{ marginTop: 2 }}
                />
                <div>
                  <div style={{ fontSize: 12.5, fontWeight: 700 }}>
                    Bloquear movimentação acima do limite WIP
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                    Trava novas entradas quando a coluna atingir seu WIP máximo configurado.
                  </div>
                </div>
              </label>

              {canEditSpace && (
                <button
                  type="button"
                  disabled={savingWf}
                  className="pm-btn pm-btn-primary"
                  onClick={() => void handleSaveWorkflow()}
                >
                  {savingWf ? 'Salvando Workflow...' : 'Salvar Regras de Workflow'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {tab === 'fields' && (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.2fr', gap: 14, alignItems: 'start' }}>
          {/* Prioridades */}
          <div className="pm-card" style={{ padding: 16 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
              <Flag size={16} color="#EA580C" />
              <h3 style={{ margin: 0, fontSize: 14, fontWeight: 700 }}>
                Prioridades do Espaço ({schema.priorities.length})
              </h3>
            </div>

            {canEditSpace && (
              <form
                onSubmit={handleCreatePriority}
                style={{ display: 'flex', gap: 8, marginBottom: 12 }}
              >
                <input
                  required
                  className="pm-input"
                  style={{ height: 32, fontSize: 12, flex: 1 }}
                  placeholder="Ex.: Crítica / Urgente"
                  value={newPrioLabel}
                  onChange={(e) => setNewPrioLabel(e.target.value)}
                />
                <input
                  type="color"
                  value={newPrioColor}
                  onChange={(e) => setNewPrioColor(e.target.value)}
                  style={{ width: 42, height: 32, padding: 2, borderRadius: 8, border: '1px solid var(--border)' }}
                />
                <button type="submit" className="pm-btn pm-btn-primary pm-btn-sm">
                  <Plus size={14} />
                  <span>Criar</span>
                </button>
              </form>
            )}

            <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
              {schema.priorities.map((pr) => (
                <div
                  key={pr.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '8px 10px',
                    borderRadius: 9,
                    border: '1px solid var(--border)',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span
                      style={{
                        width: 10,
                        height: 10,
                        borderRadius: '50%',
                        background: pr.color,
                      }}
                    />
                    <span style={{ fontSize: 13, fontWeight: 700 }}>{pr.label}</span>
                  </div>
                  {canEditSpace && (
                    <button
                      type="button"
                      className="pm-btn pm-btn-icon pm-btn-xs"
                      style={{ color: '#DC4C4C' }}
                      disabled={schema.priorities.length <= 1}
                      onClick={() => void deletePriority(activeSpaceKey, pr.id)}
                      title="Excluir prioridade"
                    >
                      <Trash2 size={13} />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* Colunas / Campos Customizados do Grid */}
          <div className="pm-card" style={{ padding: 16 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
              <Sliders size={16} color="#6467C1" />
              <h3 style={{ margin: 0, fontSize: 14, fontWeight: 700 }}>
                Colunas Customizadas no Grid ({schema.custom_fields.length})
              </h3>
            </div>

            {canEditSpace && (
              <form
                onSubmit={handleCreateGridColumn}
                style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 12, padding: 10, borderRadius: 10, background: 'var(--bg-deep)', border: '1px solid var(--border)' }}
              >
                <div style={{ display: 'grid', gridTemplateColumns: '1.4fr 1fr auto', gap: 8 }}>
                  <input
                    required
                    className="pm-input"
                    style={{ height: 32, fontSize: 12 }}
                    placeholder="Nome da coluna (ex.: Cliente / OKR)"
                    value={newFieldLabel}
                    onChange={(e) => setNewFieldLabel(e.target.value)}
                  />
                  <select
                    className="pm-input"
                    style={{ height: 34, fontSize: 12 }}
                    value={newFieldType}
                    onChange={(e) => setNewFieldType(e.target.value as CustomFieldType)}
                  >
                    <option value="text">Texto</option>
                    <option value="number">Número</option>
                    <option value="enum">Lista (Opções)</option>
                    <option value="date">Data</option>
                    <option value="boolean">Sim / Não</option>
                  </select>
                  <button type="submit" className="pm-btn pm-btn-primary pm-btn-sm">
                    <Plus size={14} />
                    <span>+ Coluna</span>
                  </button>
                </div>
                {newFieldType === 'enum' && (
                  <input
                    className="pm-input"
                    style={{ height: 30, fontSize: 12 }}
                    placeholder="Opções separadas por vírgula (ex.: Alta, Média, Baixa)"
                    value={newFieldOptions}
                    onChange={(e) => setNewFieldOptions(e.target.value)}
                  />
                )}
              </form>
            )}

            <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
              {schema.custom_fields.length === 0 && (
                <div style={{ fontSize: 12, color: 'var(--muted)', padding: '8px 4px' }}>
                  Nenhuma coluna customizada além das colunas padrão do Grid.
                </div>
              )}
              {schema.custom_fields.map((cf) => (
                <div
                  key={cf.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '8px 10px',
                    borderRadius: 9,
                    border: '1px solid var(--border)',
                  }}
                >
                  <div>
                    <div style={{ fontSize: 13, fontWeight: 700 }}>{cf.label}</div>
                    <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                      Tipo: {cf.field_type} · Chave: {cf.field_key}
                    </div>
                  </div>
                  {canEditSpace && (
                    <button
                      type="button"
                      className="pm-btn pm-btn-icon pm-btn-xs"
                      style={{ color: '#DC4C4C' }}
                      onClick={() => void deleteCustomField(activeSpaceKey, cf.id)}
                      title="Remover coluna do Grid"
                    >
                      <Trash2 size={13} />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {tab === 'members' && canManageMembers && (
        <div className="pm-card" style={{ padding: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Shield size={16} color="#6467C1" />
              <h3 style={{ margin: 0, fontSize: 14, fontWeight: 700 }}>
                Pessoas com Acesso ao Espaço {activeSpaceKey}
              </h3>
            </div>
          </div>

          {canManageMembers && (
            <form
              onSubmit={handleAddMember}
              style={{
                display: 'grid',
                gridTemplateColumns: '1.6fr 1fr auto',
                gap: 8,
                marginBottom: 14,
                padding: 10,
                borderRadius: 10,
                background: 'var(--bg-deep)',
                border: '1px solid var(--border)',
              }}
            >
              <input
                type="email"
                required
                list="space-users-datalist"
                className="pm-input"
                style={{ height: 34, fontSize: 12.5 }}
                placeholder="Digite o nome ou e-mail @grupopermaneo.com.br..."
                value={memberEmail}
                onChange={(e) => setMemberEmail(e.target.value)}
              />
              <datalist id="space-users-datalist">
                {usersDirectory.map((u) => (
                  <option key={u.id} value={u.email}>
                    {u.name} ({u.area})
                  </option>
                ))}
              </datalist>
              <select
                className="pm-input"
                style={{ height: 34, fontSize: 12.5 }}
                value={memberRole}
                onChange={(e) =>
                  setMemberRole(e.target.value as 'space_admin' | 'editor' | 'user')
                }
              >
                <option value="user">User (Cria e edita cards)</option>
                <option value="editor">Editor (Configura colunas/workflow)</option>
                <option value="space_admin">Admin do Espaço</option>
              </select>
              <button type="submit" className="pm-btn pm-btn-primary pm-btn-sm">
                <UserPlus size={14} />
                <span>Adicionar Pessoa</span>
              </button>
            </form>
          )}

          {loadingMembers ? (
            <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>Carregando membros...</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
              {canManageMembers &&
                mainAdmins.map((ma) => (
                <div
                  key={ma.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '8px 10px',
                    borderRadius: 9,
                    border: '1px solid var(--border)',
                    background: 'var(--bg-deep)',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                    <span className="pm-avatar" style={{ background: getAvatarColor(ma.initials) }}>
                      {ma.initials}
                    </span>
                    <div>
                      <div style={{ fontSize: 13, fontWeight: 700 }}>{ma.name}</div>
                      <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>{ma.email}</div>
                    </div>
                  </div>
                  <span style={{ fontSize: 11, fontWeight: 700, color: '#3A4183' }}>
                    Main Admin Global (Fixo)
                  </span>
                </div>
              ))}

              {members.map((m) => {
                const badge = getSpaceRoleBadge(m.space_role as SpaceRole);
                return (
                  <div
                    key={m.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                      padding: '8px 10px',
                      borderRadius: 9,
                      border: '1px solid var(--border)',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                      <span className="pm-avatar" style={{ background: getAvatarColor(m.initials) }}>
                        {m.initials}
                      </span>
                      <div>
                        <div style={{ fontSize: 13, fontWeight: 700 }}>{m.name}</div>
                        <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>{m.user_email}</div>
                      </div>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      {canManageMembers ? (
                        <>
                          <select
                            className="pm-input"
                            style={{ height: 34, fontSize: 12, width: 175 }}
                            value={m.space_role}
                            onChange={(e) =>
                              void updateSpaceMember(
                                activeSpaceKey,
                                m.id,
                                e.target.value as 'space_admin' | 'editor' | 'user'
                              ).then(() => loadMembers())
                            }
                          >
                            <option value="user">User</option>
                            <option value="editor">Editor</option>
                            <option value="space_admin">Admin do Espaço</option>
                          </select>
                          <button
                            type="button"
                            className="pm-btn pm-btn-icon pm-btn-xs"
                            style={{ color: '#DC4C4C' }}
                            onClick={() =>
                              void removeSpaceMember(activeSpaceKey, m.id).then(() =>
                                loadMembers()
                              )
                            }
                            title="Remover acesso ao espaço"
                          >
                            <Trash2 size={13} />
                          </button>
                        </>
                      ) : (
                        <span
                          style={{
                            fontSize: 10.5,
                            fontWeight: 700,
                            padding: '2px 8px',
                            borderRadius: 999,
                            background: badge.bg,
                            color: badge.fg,
                            border: `1px solid ${badge.border}`,
                          }}
                        >
                          {badge.shortLabel}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
