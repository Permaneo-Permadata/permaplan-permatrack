import React, { useMemo, useState } from 'react';
import {
  Building,
  Check,
  Edit3,
  FolderKanban,
  Layers,
  Plus,
  Search,
  Sparkles,
  Trash2,
  UserCheck,
  UserMinus,
  Users,
  X,
} from 'lucide-react';
import { api, ApiError } from '../api/client';
import type { OrgArea, OrgGroup, Space, User } from '../types/contract';
import { getAvatarColor } from '../utils/format';

const PRESET_COLORS = [
  '#6467C1',
  '#051235',
  '#2563EB',
  '#0EA5E9',
  '#0D9488',
  '#16A34A',
  '#D97706',
  '#EA580C',
  '#DB2777',
  '#7C3AED',
];

/* ============================================================================
 * SEÇÃO 3: TODOS OS GRUPOS MULTIDISCIPLINARES (CROSS-AREA)
 * ============================================================================ */

interface AdminGroupsSectionProps {
  groups: OrgGroup[];
  areas: OrgArea[];
  users: User[];
  spaces: Space[];
  onRefresh: () => Promise<void>;
  pushToast: (
    message: string,
    kind?: 'info' | 'success' | 'warning' | 'error'
  ) => void;
}

export const AdminGroupsSection: React.FC<AdminGroupsSectionProps> = ({
  groups,
  areas,
  users,
  spaces,
  onRefresh,
  pushToast,
}) => {
  const [showCreate, setShowCreate] = useState(groups.length === 0);
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newColor, setNewColor] = useState('#6467C1');
  const [newSelectedIds, setNewSelectedIds] = useState<string[]>([]);
  const [newAreaFilter, setNewAreaFilter] = useState<string>('all');
  const [newSearch, setNewSearch] = useState('');
  const [creating, setCreating] = useState(false);

  const [activeGroupId, setActiveGroupId] = useState<string>(
    groups[0]?.id || ''
  );
  const activeGroup = useMemo(
    () => groups.find((g) => g.id === activeGroupId) || groups[0] || null,
    [groups, activeGroupId]
  );

  // Edição de metadados do grupo selecionado
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editColor, setEditColor] = useState('#6467C1');

  // Picker de integrantes do grupo selecionado
  const [memberSearch, setMemberSearch] = useState('');
  const [memberAreaFilter, setMemberAreaFilter] = useState<string>('all');
  const [draftMemberIds, setDraftMemberIds] = useState<string[] | null>(null);
  const [savingMembers, setSavingMembers] = useState(false);

  // Concessão rápida de acesso a espaço para o grupo inteiro
  const [grantSpaceKey, setGrantSpaceKey] = useState<string>(
    spaces[0]?.key || ''
  );
  const [grantSpaceRole, setGrantSpaceRole] = useState<'editor' | 'user'>(
    'user'
  );
  const [grantingSpace, setGrantingSpace] = useState(false);

  const effectiveSelectedMemberIds = useMemo(() => {
    if (draftMemberIds !== null) return draftMemberIds;
    return activeGroup ? activeGroup.members.map((m) => m.user_id) : [];
  }, [draftMemberIds, activeGroup]);

  const effectiveSelectedSet = useMemo(
    () => new Set(effectiveSelectedMemberIds),
    [effectiveSelectedMemberIds]
  );

  // Resumo por Área do rascunho de criação
  const newSelectionBreakdown = useMemo(() => {
    const map: Record<string, number> = {};
    const set = new Set(newSelectedIds);
    for (const u of users) {
      if (set.has(u.id)) {
        const a = u.area || 'Corporativo';
        map[a] = (map[a] || 0) + 1;
      }
    }
    return map;
  }, [newSelectedIds, users]);

  // Resumo por Área do grupo em edição
  const draftBreakdown = useMemo(() => {
    const map: Record<string, number> = {};
    for (const u of users) {
      if (effectiveSelectedSet.has(u.id)) {
        const a = u.area || 'Corporativo';
        map[a] = (map[a] || 0) + 1;
      }
    }
    return map;
  }, [effectiveSelectedSet, users]);

  const filteredCreateCandidates = useMemo(() => {
    const q = newSearch.trim().toLowerCase();
    return users.filter((u) => {
      if (u.active === false) return false;
      if (newAreaFilter !== 'all' && u.area !== newAreaFilter) return false;
      if (!q) return true;
      return (
        u.name.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        (u.area || '').toLowerCase().includes(q)
      );
    });
  }, [users, newAreaFilter, newSearch]);

  const filteredGroupCandidates = useMemo(() => {
    const q = memberSearch.trim().toLowerCase();
    return users.filter((u) => {
      if (u.active === false && !effectiveSelectedSet.has(u.id)) return false;
      if (memberAreaFilter !== 'all' && u.area !== memberAreaFilter)
        return false;
      if (!q) return true;
      return (
        u.name.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        (u.area || '').toLowerCase().includes(q)
      );
    });
  }, [users, memberAreaFilter, memberSearch, effectiveSelectedSet]);

  const toggleCreateUser = (uid: string) => {
    setNewSelectedIds((prev) =>
      prev.includes(uid) ? prev.filter((x) => x !== uid) : [...prev, uid]
    );
  };

  const toggleActiveGroupMember = (uid: string) => {
    const base =
      draftMemberIds !== null
        ? draftMemberIds
        : activeGroup
          ? activeGroup.members.map((m) => m.user_id)
          : [];
    const next = base.includes(uid)
      ? base.filter((x) => x !== uid)
      : [...base, uid];
    setDraftMemberIds(next);
  };

  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    setCreating(true);
    try {
      const res = await api.createOrgGroup({
        name: newName.trim(),
        description: newDesc.trim(),
        color: newColor,
        user_ids: newSelectedIds,
      });
      pushToast(
        `Grupo "${newName.trim()}" criado com ${newSelectedIds.length} colaborador(es).`,
        'success'
      );
      setNewName('');
      setNewDesc('');
      setNewSelectedIds([]);
      setShowCreate(false);
      await onRefresh();
      if (res.group?.id) {
        setActiveGroupId(res.group.id);
        setDraftMemberIds(null);
      }
    } catch (err) {
      pushToast(
        err instanceof ApiError ? err.message : 'Erro ao criar grupo',
        'error'
      );
    } finally {
      setCreating(false);
    }
  };

  const handleSaveGroupMeta = async (groupId: string) => {
    if (!editName.trim()) return;
    try {
      await api.updateOrgGroup(groupId, {
        name: editName.trim(),
        description: editDesc.trim(),
        color: editColor,
      });
      pushToast('Grupo atualizado.', 'success');
      setEditingGroupId(null);
      await onRefresh();
    } catch (err) {
      pushToast(
        err instanceof ApiError ? err.message : 'Erro ao atualizar grupo',
        'error'
      );
    }
  };

  const handleSaveMembers = async () => {
    if (!activeGroup) return;
    setSavingMembers(true);
    try {
      await api.setOrgGroupMembers(activeGroup.id, effectiveSelectedMemberIds);
      pushToast(
        `Composição de "${activeGroup.name}" salva (${effectiveSelectedMemberIds.length} integrantes).`,
        'success'
      );
      setDraftMemberIds(null);
      await onRefresh();
    } catch (err) {
      pushToast(
        err instanceof ApiError ? err.message : 'Erro ao salvar integrantes',
        'error'
      );
    } finally {
      setSavingMembers(false);
    }
  };

  const handleDeleteGroup = async (g: OrgGroup) => {
    try {
      await api.deleteOrgGroup(g.id);
      pushToast(`Grupo "${g.name}" removido.`, 'info');
      if (activeGroupId === g.id) {
        setActiveGroupId('');
      }
      setDraftMemberIds(null);
      await onRefresh();
    } catch (err) {
      pushToast(
        err instanceof ApiError ? err.message : 'Erro ao remover grupo',
        'error'
      );
    }
  };

  const handleGrantSpace = async () => {
    if (!activeGroup || !grantSpaceKey) return;
    setGrantingSpace(true);
    try {
      const res = await api.grantOrgGroupToSpace(
        activeGroup.id,
        grantSpaceKey,
        grantSpaceRole
      );
      pushToast(
        `Grupo "${activeGroup.name}" vinculado ao espaço ${grantSpaceKey} (${res.granted_count} membros como ${grantSpaceRole === 'editor' ? 'Editor' : 'User'}).`,
        'success'
      );
      await onRefresh();
    } catch (err) {
      pushToast(
        err instanceof ApiError
          ? err.message
          : 'Erro ao conceder espaço ao grupo',
        'error'
      );
    } finally {
      setGrantingSpace(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* Banner Conceitual Clean */}
      <div
        className="pm-card"
        style={{
          padding: '14px 18px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          flexWrap: 'wrap',
          background: '#F8F9FE',
          borderColor: '#D8DCF2',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <div
            style={{
              width: 36,
              height: 36,
              borderRadius: 10,
              background: '#EEF0FA',
              color: '#3A4183',
              display: 'grid',
              placeItems: 'center',
              flexShrink: 0,
            }}
          >
            <Sparkles size={18} />
          </div>
          <div>
            <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--text)' }}>
              Grupos Multidisciplinares (Mistura de Áreas)
            </div>
            <div style={{ fontSize: 12, color: 'var(--muted)' }}>
              Selecione colaboradores individualmente de diferentes setores — ex.:{' '}
              <strong>Campanha XPTO</strong> unindo integrantes de{' '}
              <em>Marketing</em>, <em>Dados &amp; IA</em> e <em>Comercial</em>.
            </div>
          </div>
        </div>

        <button
          type="button"
          className="pm-btn pm-btn-primary"
          onClick={() => setShowCreate((v) => !v)}
        >
          <Plus size={14} />
          <span>{showCreate ? 'Fechar Criação' : '+ Novo Grupo'}</span>
        </button>
      </div>

      {/* Formulário de Criação de Grupo Multidisciplinar */}
      {showCreate && (
        <form
          onSubmit={handleCreateGroup}
          className="pm-card"
          style={{
            padding: 18,
            display: 'flex',
            flexDirection: 'column',
            gap: 14,
            border: '1px solid #C7CBF0',
          }}
        >
          <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--text)' }}>
            Criar Novo Grupo Multidisciplinar
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
              gap: 12,
            }}
          >
            <label className="pm-field-label">
              <span>Nome do Grupo / Iniciativa *</span>
              <input
                type="text"
                className="pm-input"
                placeholder="Ex.: Campanha XPTO, Squad Lançamento Q1..."
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                required
              />
            </label>

            <label className="pm-field-label">
              <span>Objetivo / Escopo</span>
              <input
                type="text"
                className="pm-input"
                placeholder="Ex.: Operação integrada Marketing + Dados + Comercial"
                value={newDesc}
                onChange={(e) => setNewDesc(e.target.value)}
              />
            </label>

            <div className="pm-field-label">
              <span>Cor de Identificação</span>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  paddingTop: 4,
                  flexWrap: 'wrap',
                }}
              >
                {PRESET_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setNewColor(c)}
                    aria-label={`Cor ${c}`}
                    style={{
                      width: 22,
                      height: 22,
                      borderRadius: 999,
                      background: c,
                      border:
                        newColor === c
                          ? '2.5px solid #051235'
                          : '1px solid rgba(0,0,0,0.12)',
                      cursor: 'pointer',
                      transform: newColor === c ? 'scale(1.12)' : 'none',
                    }}
                  />
                ))}
              </div>
            </div>
          </div>

          {/* Seletor Individual Filtrável por Área */}
          <div
            style={{
              border: '1px solid var(--border)',
              borderRadius: 10,
              padding: 12,
              background: 'var(--bg-subtle)',
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                flexWrap: 'wrap',
              }}
            >
              <div style={{ fontSize: 12.5, fontWeight: 700 }}>
                Selecionar Integrantes Individualmente ({newSelectedIds.length}{' '}
                selecionados)
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {Object.entries(newSelectionBreakdown).map(([areaName, cnt]) => (
                  <span
                    key={areaName}
                    style={{
                      fontSize: 11,
                      fontWeight: 700,
                      padding: '2px 8px',
                      borderRadius: 999,
                      background: '#EEF0FA',
                      color: '#3A4183',
                      border: '1px solid #D5D9F2',
                    }}
                  >
                    {areaName}: {cnt}
                  </span>
                ))}
              </div>
            </div>

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <div
                style={{
                  position: 'relative',
                  flex: '1 1 220px',
                  display: 'flex',
                  alignItems: 'center',
                }}
              >
                <Search
                  size={14}
                  style={{
                    position: 'absolute',
                    left: 10,
                    color: 'var(--muted)',
                    pointerEvents: 'none',
                  }}
                />
                <input
                  type="search"
                  className="pm-input"
                  style={{ paddingLeft: 32, width: '100%' }}
                  placeholder="Buscar colaborador por nome ou e-mail..."
                  value={newSearch}
                  onChange={(e) => setNewSearch(e.target.value)}
                />
              </div>

              <select
                className="pm-select"
                style={{ minWidth: 190 }}
                value={newAreaFilter}
                onChange={(e) => setNewAreaFilter(e.target.value)}
                aria-label="Filtrar colaboradores por Área"
              >
                <option value="all">Todas as Áreas ({users.length})</option>
                {areas.map((a) => (
                  <option key={a.id} value={a.name}>
                    {a.name} ({a.member_count})
                  </option>
                ))}
              </select>
            </div>

            <div
              style={{
                maxHeight: 220,
                overflowY: 'auto',
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(250px, 1fr))',
                gap: 6,
                paddingRight: 4,
              }}
            >
              {filteredCreateCandidates.map((u) => {
                const checked = newSelectedIds.includes(u.id);
                return (
                  <label
                    key={u.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      padding: '7px 10px',
                      borderRadius: 8,
                      background: checked ? '#EEF0FA' : 'var(--surface)',
                      border: checked
                        ? '1px solid #6467C1'
                        : '1px solid var(--border)',
                      cursor: 'pointer',
                      fontSize: 12,
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleCreateUser(u.id)}
                    />
                    <span
                      className="pm-avatar"
                      style={{
                        background: getAvatarColor(u.initials),
                        width: 24,
                        height: 24,
                        fontSize: 10,
                        flexShrink: 0,
                      }}
                    >
                      {u.initials}
                    </span>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div
                        style={{
                          fontWeight: 600,
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                        }}
                      >
                        {u.name}
                      </div>
                      <div
                        style={{
                          fontSize: 10.5,
                          color: 'var(--muted)',
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                        }}
                      >
                        {u.area || 'Corporativo'}
                      </div>
                    </div>
                  </label>
                );
              })}
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button
              type="button"
              className="pm-btn"
              onClick={() => setShowCreate(false)}
            >
              Cancelar
            </button>
            <button
              type="submit"
              className="pm-btn pm-btn-primary"
              disabled={creating || !newName.trim()}
            >
              <Check size={14} />
              <span>{creating ? 'Criando...' : 'Criar Grupo'}</span>
            </button>
          </div>
        </form>
      )}

      {/* Layout Principal: Lista de Grupos + Painel de Composição */}
      {groups.length === 0 ? (
        <div
          className="pm-card"
          style={{ padding: 32, textAlign: 'center', color: 'var(--muted)' }}
        >
          Nenhum grupo multidisciplinar criado ainda. Clique em{' '}
          <strong>+ Novo Grupo</strong> acima para montar seu primeiro grupo
          combinando integrantes de diferentes Áreas.
        </div>
      ) : (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'minmax(290px, 360px) minmax(0, 1fr)',
            gap: 16,
            alignItems: 'start',
          }}
        >
          {/* Coluna Esquerda: Todos os Grupos */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {groups.map((g) => {
              const isSelected = activeGroup?.id === g.id;
              const isEditing = editingGroupId === g.id;
              return (
                <div
                  key={g.id}
                  className="pm-card"
                  onClick={() => {
                    if (activeGroup?.id !== g.id) {
                      setActiveGroupId(g.id);
                      setDraftMemberIds(null);
                    }
                  }}
                  style={{
                    padding: 14,
                    cursor: 'pointer',
                    border: isSelected
                      ? `2px solid ${g.color || '#6467C1'}`
                      : '1px solid var(--border)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  {isEditing ? (
                    <div
                      style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <input
                        type="text"
                        className="pm-input"
                        value={editName}
                        onChange={(e) => setEditName(e.target.value)}
                      />
                      <input
                        type="text"
                        className="pm-input"
                        value={editDesc}
                        placeholder="Descrição"
                        onChange={(e) => setEditDesc(e.target.value)}
                      />
                      <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                        <button
                          type="button"
                          className="pm-btn pm-btn-sm"
                          onClick={() => setEditingGroupId(null)}
                        >
                          Cancelar
                        </button>
                        <button
                          type="button"
                          className="pm-btn pm-btn-primary pm-btn-sm"
                          onClick={() => handleSaveGroupMeta(g.id)}
                        >
                          Salvar
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div
                        style={{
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
                            gap: 8,
                            minWidth: 0,
                          }}
                        >
                          <span
                            style={{
                              width: 10,
                              height: 10,
                              borderRadius: 999,
                              background: g.color || '#6467C1',
                              flexShrink: 0,
                            }}
                          />
                          <strong
                            style={{
                              fontSize: 13.5,
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                            }}
                          >
                            {g.name}
                          </strong>
                        </div>

                        <div
                          style={{ display: 'flex', alignItems: 'center', gap: 4 }}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <span
                            style={{
                              fontSize: 11,
                              fontWeight: 700,
                              padding: '2px 8px',
                              borderRadius: 999,
                              background: 'var(--bg-subtle)',
                              border: '1px solid var(--border)',
                            }}
                          >
                            {g.member_count} membros
                          </span>
                          <button
                            type="button"
                            className="pm-btn pm-btn-icon pm-btn-sm"
                            title="Editar nome/descrição do grupo"
                            onClick={() => {
                              setEditingGroupId(g.id);
                              setEditName(g.name);
                              setEditDesc(g.description || '');
                              setEditColor(g.color || '#6467C1');
                            }}
                          >
                            <Edit3 size={12} />
                          </button>
                          <button
                            type="button"
                            className="pm-btn pm-btn-icon pm-btn-sm"
                            title="Excluir grupo"
                            style={{ color: '#DC4C4C' }}
                            onClick={() => handleDeleteGroup(g)}
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </div>

                      {g.description && (
                        <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                          {g.description}
                        </div>
                      )}

                      {/* Quebra por Área do Grupo */}
                      <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                        {Object.entries(g.area_breakdown || {}).map(
                          ([areaName, count]) => (
                            <span
                              key={areaName}
                              style={{
                                fontSize: 10.5,
                                fontWeight: 600,
                                padding: '2px 7px',
                                borderRadius: 999,
                                background: '#EEF0FA',
                                color: '#3A4183',
                              }}
                            >
                              {areaName}: {count}
                            </span>
                          )
                        )}
                      </div>
                    </>
                  )}
                </div>
              );
            })}
          </div>

          {/* Coluna Direita: Detalhe e Seletor Multissetorial do Grupo Ativo */}
          {activeGroup && (
            <div
              className="pm-card"
              style={{
                padding: 18,
                display: 'flex',
                flexDirection: 'column',
                gap: 14,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                  flexWrap: 'wrap',
                  paddingBottom: 12,
                  borderBottom: '1px solid var(--border)',
                }}
              >
                <div>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                    }}
                  >
                    <span
                      style={{
                        width: 12,
                        height: 12,
                        borderRadius: 999,
                        background: activeGroup.color || '#6467C1',
                      }}
                    />
                    <h3 style={{ margin: 0, fontSize: 16 }}>
                      {activeGroup.name}
                    </h3>
                  </div>
                  <div
                    style={{
                      fontSize: 12,
                      color: 'var(--muted)',
                      marginTop: 3,
                    }}
                  >
                    {effectiveSelectedMemberIds.length} integrante(s) em{' '}
                    {Object.keys(draftBreakdown).length} área(s) distintas
                  </div>
                </div>

                {/* Ação Rápida: Liberar Grupo Inteiro em um Espaço */}
                {spaces.length > 0 && (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      flexWrap: 'wrap',
                      background: 'var(--bg-subtle)',
                      padding: '6px 10px',
                      borderRadius: 10,
                      border: '1px solid var(--border)',
                    }}
                  >
                    <FolderKanban size={14} color="#6467C1" />
                    <span style={{ fontSize: 11.5, fontWeight: 600 }}>
                      Liberar grupo no espaço:
                    </span>
                    <select
                      className="pm-select"
                      style={{ height: 30, fontSize: 12 }}
                      value={grantSpaceKey}
                      onChange={(e) => setGrantSpaceKey(e.target.value)}
                      aria-label="Escolher espaço para liberar ao grupo"
                    >
                      {spaces.map((s) => (
                        <option key={s.key} value={s.key}>
                          {s.key} · {s.name}
                        </option>
                      ))}
                    </select>
                    <select
                      className="pm-select"
                      style={{ height: 30, fontSize: 12 }}
                      value={grantSpaceRole}
                      onChange={(e) =>
                        setGrantSpaceRole(e.target.value as 'editor' | 'user')
                      }
                      aria-label="Papel do grupo no espaço"
                    >
                      <option value="user">como User</option>
                      <option value="editor">como Editor</option>
                    </select>
                    <button
                      type="button"
                      className="pm-btn pm-btn-indigo pm-btn-sm"
                      disabled={grantingSpace || activeGroup.member_count === 0}
                      onClick={handleGrantSpace}
                    >
                      {grantingSpace ? 'Aplicando...' : 'Conceder Acesso'}
                    </button>
                  </div>
                )}
              </div>

              {/* Composição por Área ao Vivo */}
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {Object.entries(draftBreakdown).map(([areaName, count]) => (
                  <span
                    key={areaName}
                    style={{
                      fontSize: 11.5,
                      fontWeight: 700,
                      padding: '3px 10px',
                      borderRadius: 999,
                      background: '#EEF0FA',
                      color: '#3A4183',
                      border: '1px solid #D5D9F2',
                    }}
                  >
                    {areaName}: {count} colaborador(es)
                  </span>
                ))}
              </div>

              {/* Chips dos Integrantes Atuais */}
              {effectiveSelectedMemberIds.length > 0 && (
                <div
                  style={{
                    display: 'flex',
                    gap: 6,
                    flexWrap: 'wrap',
                    padding: 10,
                    borderRadius: 10,
                    background: 'var(--bg-subtle)',
                    border: '1px solid var(--border)',
                  }}
                >
                  {users
                    .filter((u) => effectiveSelectedSet.has(u.id))
                    .map((u) => (
                      <span
                        key={u.id}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 6,
                          padding: '3px 8px 3px 5px',
                          borderRadius: 999,
                          background: 'var(--surface)',
                          border: '1px solid var(--border)',
                          fontSize: 11.5,
                        }}
                      >
                        <span
                          className="pm-avatar"
                          style={{
                            background: getAvatarColor(u.initials),
                            width: 18,
                            height: 18,
                            fontSize: 9,
                          }}
                        >
                          {u.initials}
                        </span>
                        <strong>{u.name}</strong>
                        <span style={{ color: 'var(--muted)', fontSize: 10.5 }}>
                          ({u.area})
                        </span>
                        <button
                          type="button"
                          onClick={() => toggleActiveGroupMember(u.id)}
                          title="Remover do grupo"
                          style={{
                            border: 'none',
                            background: 'transparent',
                            color: '#DC4C4C',
                            cursor: 'pointer',
                            padding: 0,
                            display: 'inline-flex',
                          }}
                        >
                          <X size={12} />
                        </button>
                      </span>
                    ))}
                </div>
              )}

              {/* Filtro e Seleção Individual de Colaboradores de Qualquer Área */}
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <div
                  style={{
                    position: 'relative',
                    flex: '1 1 220px',
                    display: 'flex',
                    alignItems: 'center',
                  }}
                >
                  <Search
                    size={14}
                    style={{
                      position: 'absolute',
                      left: 10,
                      color: 'var(--muted)',
                      pointerEvents: 'none',
                    }}
                  />
                  <input
                    type="search"
                    className="pm-input"
                    style={{ paddingLeft: 32, width: '100%' }}
                    placeholder="Filtrar qualquer colaborador da empresa para incluir/remover..."
                    value={memberSearch}
                    onChange={(e) => setMemberSearch(e.target.value)}
                  />
                </div>

                <select
                  className="pm-select"
                  style={{ minWidth: 190 }}
                  value={memberAreaFilter}
                  onChange={(e) => setMemberAreaFilter(e.target.value)}
                  aria-label="Filtrar por Área"
                >
                  <option value="all">Todas as Áreas ({users.length})</option>
                  {areas.map((a) => (
                    <option key={a.id} value={a.name}>
                      {a.name} ({a.member_count})
                    </option>
                  ))}
                </select>

                {draftMemberIds !== null && (
                  <button
                    type="button"
                    className="pm-btn pm-btn-primary"
                    disabled={savingMembers}
                    onClick={handleSaveMembers}
                  >
                    <UserCheck size={14} />
                    <span>
                      {savingMembers ? 'Salvando...' : 'Salvar Alterações'}
                    </span>
                  </button>
                )}
              </div>

              <div
                style={{
                  maxHeight: 340,
                  overflowY: 'auto',
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fill, minmax(245px, 1fr))',
                  gap: 6,
                  paddingRight: 4,
                }}
              >
                {filteredGroupCandidates.map((u) => {
                  const checked = effectiveSelectedSet.has(u.id);
                  return (
                    <label
                      key={u.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        padding: '7px 10px',
                        borderRadius: 8,
                        background: checked ? '#EEF0FA' : 'var(--surface)',
                        border: checked
                          ? '1px solid #6467C1'
                          : '1px solid var(--border)',
                        cursor: 'pointer',
                        fontSize: 12,
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleActiveGroupMember(u.id)}
                      />
                      <span
                        className="pm-avatar"
                        style={{
                          background: getAvatarColor(u.initials),
                          width: 24,
                          height: 24,
                          fontSize: 10,
                          flexShrink: 0,
                        }}
                      >
                        {u.initials}
                      </span>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div
                          style={{
                            fontWeight: 600,
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                          }}
                        >
                          {u.name}
                        </div>
                        <div
                          style={{
                            fontSize: 10.5,
                            color: 'var(--muted)',
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                          }}
                        >
                          {u.area || 'Corporativo'} · {u.email.split('@')[0]}
                        </div>
                      </div>
                    </label>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

/* ============================================================================
 * SEÇÃO 4: TODAS AS ÁREAS / SETORES ORGANIZACIONAIS
 * ============================================================================ */

interface AdminAreasSectionProps {
  areas: OrgArea[];
  users: User[];
  onRefresh: () => Promise<void>;
  pushToast: (
    message: string,
    kind?: 'info' | 'success' | 'warning' | 'error'
  ) => void;
}

export const AdminAreasSection: React.FC<AdminAreasSectionProps> = ({
  areas,
  users,
  onRefresh,
  pushToast,
}) => {
  const [showCreate, setShowCreate] = useState(false);
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newColor, setNewColor] = useState('#6467C1');
  const [creating, setCreating] = useState(false);

  const [selectedAreaId, setSelectedAreaId] = useState<string>(
    areas[0]?.id || ''
  );
  const selectedArea = useMemo(
    () => areas.find((a) => a.id === selectedAreaId) || areas[0] || null,
    [areas, selectedAreaId]
  );

  const [editingAreaId, setEditingAreaId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editDesc, setEditDesc] = useState('');

  // Alocação rápida de colaboradores para o setor selecionado
  const [assignSearch, setAssignSearch] = useState('');
  const [onlyCorporativo, setOnlyCorporativo] = useState(false);
  const [selectedToMoveIds, setSelectedToMoveIds] = useState<string[]>([]);
  const [movingUsers, setMovingUsers] = useState(false);

  const areaMembers = useMemo(() => {
    if (!selectedArea) return [];
    const target = selectedArea.name.toLowerCase();
    return users.filter((u) => (u.area || 'Corporativo').toLowerCase() === target);
  }, [users, selectedArea]);

  const moveCandidates = useMemo(() => {
    if (!selectedArea) return [];
    const target = selectedArea.name.toLowerCase();
    const q = assignSearch.trim().toLowerCase();
    return users.filter((u) => {
      const curArea = (u.area || 'Corporativo').toLowerCase();
      if (curArea === target) return false;
      if (onlyCorporativo && curArea !== 'corporativo') return false;
      if (!q) return true;
      return (
        u.name.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        curArea.includes(q)
      );
    });
  }, [users, selectedArea, assignSearch, onlyCorporativo]);

  const handleCreateArea = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    setCreating(true);
    try {
      const res = await api.createOrgArea({
        name: newName.trim(),
        description: newDesc.trim(),
        color: newColor,
      });
      pushToast(`Área "${newName.trim()}" criada.`, 'success');
      setNewName('');
      setNewDesc('');
      setShowCreate(false);
      await onRefresh();
      if (res.area?.id) {
        setSelectedAreaId(res.area.id);
      }
    } catch (err) {
      pushToast(
        err instanceof ApiError ? err.message : 'Erro ao criar Área',
        'error'
      );
    } finally {
      setCreating(false);
    }
  };

  const handleSaveAreaEdit = async (areaId: string) => {
    if (!editName.trim()) return;
    try {
      await api.updateOrgArea(areaId, {
        name: editName.trim(),
        description: editDesc.trim(),
      });
      pushToast('Área atualizada em todo o diretório.', 'success');
      setEditingAreaId(null);
      await onRefresh();
    } catch (err) {
      pushToast(
        err instanceof ApiError ? err.message : 'Erro ao renomear Área',
        'error'
      );
    }
  };

  const handleDeleteArea = async (a: OrgArea) => {
    if (a.name.toLowerCase() === 'corporativo') return;
    try {
      const res = await api.deleteOrgArea(a.id);
      pushToast(
        `Área "${a.name}" removida (${res.migrated_users || 0} colaboradores movidos para Corporativo).`,
        'info'
      );
      if (selectedAreaId === a.id) {
        setSelectedAreaId('');
      }
      await onRefresh();
    } catch (err) {
      pushToast(
        err instanceof ApiError ? err.message : 'Erro ao excluir Área',
        'error'
      );
    }
  };

  const handleBatchAssignToArea = async () => {
    if (!selectedArea || selectedToMoveIds.length === 0) return;
    setMovingUsers(true);
    try {
      const res = await api.assignUsersToArea(
        selectedArea.id,
        selectedToMoveIds
      );
      pushToast(
        `${res.updated_users} colaborador(es) alocados no setor "${selectedArea.name}".`,
        'success'
      );
      setSelectedToMoveIds([]);
      await onRefresh();
    } catch (err) {
      pushToast(
        err instanceof ApiError ? err.message : 'Erro ao alocar colaboradores',
        'error'
      );
    } finally {
      setMovingUsers(false);
    }
  };

  const handleRemoveFromAreaToCorporativo = async (userObj: User) => {
    const corpArea = areas.find(
      (a) => a.name.toLowerCase() === 'corporativo'
    );
    try {
      if (corpArea) {
        await api.assignUsersToArea(corpArea.id, [userObj.id]);
      } else {
        await api.patchAdminUser(userObj.id, { area: 'Corporativo' });
      }
      pushToast(`${userObj.name} movido para Corporativo.`, 'info');
      await onRefresh();
    } catch (err) {
      pushToast(
        err instanceof ApiError ? err.message : 'Erro ao mover colaborador',
        'error'
      );
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* Banner Conceitual Clean */}
      <div
        className="pm-card"
        style={{
          padding: '14px 18px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          flexWrap: 'wrap',
          background: '#F8F9FE',
          borderColor: '#D8DCF2',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <div
            style={{
              width: 36,
              height: 36,
              borderRadius: 10,
              background: '#EEF0FA',
              color: '#051235',
              display: 'grid',
              placeItems: 'center',
              flexShrink: 0,
            }}
          >
            <Building size={18} />
          </div>
          <div>
            <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--text)' }}>
              Áreas / Setores Organizacionais (Lotação Única por Colaborador)
            </div>
            <div style={{ fontSize: 12, color: 'var(--muted)' }}>
              Define o departamento oficial ao qual cada funcionário pertence (ex.:{' '}
              <em>Financeiro</em>, <em>Dados &amp; IA</em>, <em>Jurídico</em>,{' '}
              <em>Marketing</em>, <em>Comercial</em>).
            </div>
          </div>
        </div>

        <button
          type="button"
          className="pm-btn pm-btn-primary"
          onClick={() => setShowCreate((v) => !v)}
        >
          <Plus size={14} />
          <span>{showCreate ? 'Fechar' : '+ Nova Área'}</span>
        </button>
      </div>

      {showCreate && (
        <form
          onSubmit={handleCreateArea}
          className="pm-card"
          style={{
            padding: 16,
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
            gap: 12,
            alignItems: 'end',
            border: '1px solid #C7CBF0',
          }}
        >
          <label className="pm-field-label">
            <span>Nome da Área / Setor *</span>
            <input
              type="text"
              className="pm-input"
              placeholder="Ex.: Jurídico, Financeiro, Marketing..."
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              required
            />
          </label>

          <label className="pm-field-label">
            <span>Descrição do Setor</span>
            <input
              type="text"
              className="pm-input"
              placeholder="Atuação principal da área..."
              value={newDesc}
              onChange={(e) => setNewDesc(e.target.value)}
            />
          </label>

          <div className="pm-field-label">
            <span>Cor</span>
            <div style={{ display: 'flex', gap: 5, paddingTop: 4 }}>
              {PRESET_COLORS.slice(0, 7).map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setNewColor(c)}
                  aria-label={`Cor ${c}`}
                  style={{
                    width: 22,
                    height: 22,
                    borderRadius: 999,
                    background: c,
                    border:
                      newColor === c
                        ? '2.5px solid #051235'
                        : '1px solid rgba(0,0,0,0.12)',
                    cursor: 'pointer',
                  }}
                />
              ))}
            </div>
          </div>

          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <button
              type="button"
              className="pm-btn"
              onClick={() => setShowCreate(false)}
            >
              Cancelar
            </button>
            <button
              type="submit"
              className="pm-btn pm-btn-primary"
              disabled={creating || !newName.trim()}
            >
              {creating ? 'Salvando...' : 'Criar Área'}
            </button>
          </div>
        </form>
      )}

      {/* Layout Mestre-Detalhe: Cards de Áreas + Lotação da Área Selecionada */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'minmax(290px, 370px) minmax(0, 1fr)',
          gap: 16,
          alignItems: 'start',
        }}
      >
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            maxHeight: '72vh',
            overflowY: 'auto',
            paddingRight: 4,
          }}
        >
          {areas.map((a) => {
            const isSelected = selectedArea?.id === a.id;
            const isEditing = editingAreaId === a.id;
            const isCorpDefault = a.name.toLowerCase() === 'corporativo';

            return (
              <div
                key={a.id}
                className="pm-card"
                onClick={() => {
                  setSelectedAreaId(a.id);
                  setSelectedToMoveIds([]);
                }}
                style={{
                  padding: '12px 14px',
                  cursor: 'pointer',
                  border: isSelected
                    ? `2px solid ${a.color || '#6467C1'}`
                    : '1px solid var(--border)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                {isEditing ? (
                  <div
                    style={{ display: 'flex', flexDirection: 'column', gap: 6 }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <input
                      type="text"
                      className="pm-input"
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                    />
                    <input
                      type="text"
                      className="pm-input"
                      value={editDesc}
                      placeholder="Descrição"
                      onChange={(e) => setEditDesc(e.target.value)}
                    />
                    <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                      <button
                        type="button"
                        className="pm-btn pm-btn-sm"
                        onClick={() => setEditingAreaId(null)}
                      >
                        Cancelar
                      </button>
                      <button
                        type="button"
                        className="pm-btn pm-btn-primary pm-btn-sm"
                        onClick={() => handleSaveAreaEdit(a.id)}
                      >
                        Salvar
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span
                          style={{
                            width: 10,
                            height: 10,
                            borderRadius: 999,
                            background: a.color || '#6467C1',
                          }}
                        />
                        <strong style={{ fontSize: 13.5 }}>{a.name}</strong>
                      </div>

                      <div
                        style={{ display: 'flex', alignItems: 'center', gap: 4 }}
                        onClick={(e) => e.stopPropagation()}
                      >
                        <span
                          style={{
                            fontSize: 11,
                            fontWeight: 700,
                            padding: '2px 8px',
                            borderRadius: 999,
                            background: 'var(--bg-subtle)',
                            border: '1px solid var(--border)',
                          }}
                        >
                          {a.member_count} pessoas
                        </span>
                        {!isCorpDefault && (
                          <>
                            <button
                              type="button"
                              className="pm-btn pm-btn-icon pm-btn-sm"
                              title="Renomear/editar Área"
                              onClick={() => {
                                setEditingAreaId(a.id);
                                setEditName(a.name);
                                setEditDesc(a.description || '');
                              }}
                            >
                              <Edit3 size={12} />
                            </button>
                            <button
                              type="button"
                              className="pm-btn pm-btn-icon pm-btn-sm"
                              title="Excluir Área (move lotados para Corporativo)"
                              style={{ color: '#DC4C4C' }}
                              onClick={() => handleDeleteArea(a)}
                            >
                              <Trash2 size={12} />
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                    {a.description && (
                      <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                        {a.description}
                      </div>
                    )}
                  </>
                )}
              </div>
            );
          })}
        </div>

        {/* Painel Direito: Integrantes do Setor + Alocação Rápida em Lote */}
        {selectedArea && (
          <div
            className="pm-card"
            style={{
              padding: 18,
              display: 'flex',
              flexDirection: 'column',
              gap: 16,
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                flexWrap: 'wrap',
                paddingBottom: 12,
                borderBottom: '1px solid var(--border)',
              }}
            >
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Layers size={16} color={selectedArea.color || '#6467C1'} />
                  <h3 style={{ margin: 0, fontSize: 16 }}>
                    Setor: {selectedArea.name}
                  </h3>
                </div>
                <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 3 }}>
                  {areaMembers.length} colaborador(es) lotados atualmente neste
                  setor.
                </div>
              </div>
            </div>

            {/* Lista de Colaboradores Lotados na Área */}
            <div>
              <div
                style={{
                  fontSize: 12,
                  fontWeight: 700,
                  color: 'var(--muted)',
                  textTransform: 'uppercase',
                  letterSpacing: '0.04em',
                  marginBottom: 8,
                }}
              >
                Colaboradores Lotados em {selectedArea.name} ({areaMembers.length})
              </div>
              {areaMembers.length === 0 ? (
                <div
                  style={{
                    padding: 16,
                    borderRadius: 8,
                    background: 'var(--bg-subtle)',
                    fontSize: 12.5,
                    color: 'var(--muted)',
                  }}
                >
                  Nenhum colaborador lotado nesta Área ainda. Selecione abaixo
                  para mover colaboradores para <strong>{selectedArea.name}</strong>.
                </div>
              ) : (
                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    gap: 6,
                    maxHeight: 190,
                    overflowY: 'auto',
                    padding: 10,
                    borderRadius: 10,
                    background: 'var(--bg-subtle)',
                    border: '1px solid var(--border)',
                  }}
                >
                  {areaMembers.map((u) => (
                    <span
                      key={u.id}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        padding: '4px 9px 4px 5px',
                        borderRadius: 999,
                        background: 'var(--surface)',
                        border: '1px solid var(--border)',
                        fontSize: 12,
                      }}
                    >
                      <span
                        className="pm-avatar"
                        style={{
                          background: getAvatarColor(u.initials),
                          width: 20,
                          height: 20,
                          fontSize: 9.5,
                        }}
                      >
                        {u.initials}
                      </span>
                      <strong>{u.name}</strong>
                      {selectedArea.name.toLowerCase() !== 'corporativo' && (
                        <button
                          type="button"
                          title="Retornar para Corporativo"
                          onClick={() => handleRemoveFromAreaToCorporativo(u)}
                          style={{
                            border: 'none',
                            background: 'transparent',
                            color: 'var(--muted)',
                            cursor: 'pointer',
                            padding: 0,
                            display: 'inline-flex',
                          }}
                        >
                          <UserMinus size={12} />
                        </button>
                      )}
                    </span>
                  ))}
                </div>
              )}
            </div>

            {/* Alocar Colaboradores de Outras Áreas / Corporativo para este Setor */}
            {selectedArea.name.toLowerCase() !== 'corporativo' && (
              <div
                style={{
                  borderTop: '1px solid var(--border)',
                  paddingTop: 14,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    flexWrap: 'wrap',
                  }}
                >
                  <div style={{ fontSize: 13, fontWeight: 700 }}>
                    Alocar Colaboradores em {selectedArea.name}
                  </div>
                  {selectedToMoveIds.length > 0 && (
                    <button
                      type="button"
                      className="pm-btn pm-btn-primary pm-btn-sm"
                      disabled={movingUsers}
                      onClick={handleBatchAssignToArea}
                    >
                      <Users size={13} />
                      <span>
                        {movingUsers
                          ? 'Alocando...'
                          : `Mover ${selectedToMoveIds.length} para ${selectedArea.name}`}
                      </span>
                    </button>
                  )}
                </div>

                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    flexWrap: 'wrap',
                  }}
                >
                  <div
                    style={{
                      position: 'relative',
                      flex: '1 1 220px',
                      display: 'flex',
                      alignItems: 'center',
                    }}
                  >
                    <Search
                      size={14}
                      style={{
                        position: 'absolute',
                        left: 10,
                        color: 'var(--muted)',
                        pointerEvents: 'none',
                      }}
                    />
                    <input
                      type="search"
                      className="pm-input"
                      style={{ paddingLeft: 32, width: '100%' }}
                      placeholder="Buscar colaborador por nome, e-mail ou área atual..."
                      value={assignSearch}
                      onChange={(e) => setAssignSearch(e.target.value)}
                    />
                  </div>

                  <label
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      fontSize: 12,
                      cursor: 'pointer',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={onlyCorporativo}
                      onChange={(e) => setOnlyCorporativo(e.target.checked)}
                    />
                    <span>Apenas sem setor definido (Corporativo)</span>
                  </label>
                </div>

                <div
                  style={{
                    maxHeight: 260,
                    overflowY: 'auto',
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fill, minmax(245px, 1fr))',
                    gap: 6,
                    paddingRight: 4,
                  }}
                >
                  {moveCandidates.map((u) => {
                    const checked = selectedToMoveIds.includes(u.id);
                    return (
                      <label
                        key={u.id}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 8,
                          padding: '7px 10px',
                          borderRadius: 8,
                          background: checked ? '#EEF0FA' : 'var(--surface)',
                          border: checked
                            ? '1px solid #6467C1'
                            : '1px solid var(--border)',
                          cursor: 'pointer',
                          fontSize: 12,
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setSelectedToMoveIds((prev) =>
                              prev.includes(u.id)
                                ? prev.filter((x) => x !== u.id)
                                : [...prev, u.id]
                            )
                          }
                        />
                        <span
                          className="pm-avatar"
                          style={{
                            background: getAvatarColor(u.initials),
                            width: 22,
                            height: 22,
                            fontSize: 9.5,
                            flexShrink: 0,
                          }}
                        >
                          {u.initials}
                        </span>
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div
                            style={{
                              fontWeight: 600,
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                            }}
                          >
                            {u.name}
                          </div>
                          <div
                            style={{
                              fontSize: 10.5,
                              color: 'var(--muted)',
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                            }}
                          >
                            Atual: {u.area || 'Corporativo'}
                          </div>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
