import React, { useEffect, useId, useRef, useState } from 'react';
import {
  Lock,
  ShieldCheck,
  Trash2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import type { SpaceMember, SpaceRole, User } from '../types/contract';
import {
  canManageMembersRole,
  getAvatarColor,
  getSpaceRoleBadge,
  resolveEffectiveSpaceRole,
} from '../utils/format';

const DEFAULT_IMMUTABLE_MAIN_ADMINS: Pick<
  User,
  'id' | 'name' | 'email' | 'initials'
>[] = [
  {
    id: 'usr_vp',
    name: 'Vinicius Pinheiro',
    email: 'vinicius.pinheiro@grupopermaneo.com.br',
    initials: 'VP',
  },
  {
    id: 'usr_gp',
    name: 'Guilherme Pandur',
    email: 'guilherme.pandur@grupopermaneo.com.br',
    initials: 'GP',
  },
];

export const SpacePermissionsModal: React.FC = () => {
  const isOpen = useAppStore((s) => s.isSpacePermissionsModalOpen);
  const setOpen = useAppStore((s) => s.setSpacePermissionsModalOpen);
  const currentUser = useAppStore((s) => s.currentUser);
  const activeSpaceKey = useAppStore((s) => s.activeSpaceKey);
  const spaces = useAppStore((s) => s.spaces);
  const schema = useAppStore((s) => s.schema);

  const getSpaceMembers = useAppStore((s) => s.getSpaceMembers);
  const addSpaceMember = useAppStore((s) => s.addSpaceMember);
  const updateSpaceMember = useAppStore((s) => s.updateSpaceMember);
  const removeSpaceMember = useAppStore((s) => s.removeSpaceMember);
  const deleteSpace = useAppStore((s) => s.deleteSpace);

  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();

  const [loading, setLoading] = useState(false);
  const [mainAdmins, setMainAdmins] = useState<
    Pick<User, 'id' | 'name' | 'email' | 'initials'>[]
  >(DEFAULT_IMMUTABLE_MAIN_ADMINS);
  const [members, setMembers] = useState<SpaceMember[]>([]);
  const [serverRole, setServerRole] = useState<SpaceRole | null>(null);

  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteName, setInviteName] = useState('');
  const [inviteRole, setInviteRole] = useState<
    'space_admin' | 'editor' | 'user'
  >('editor');
  const [submitting, setSubmitting] = useState(false);
  const [confirmDeleteSpace, setConfirmDeleteSpace] = useState(false);

  const effectiveRole =
    serverRole ||
    resolveEffectiveSpaceRole(currentUser, schema, spaces, activeSpaceKey);
  const isMainAdmin = effectiveRole === 'main_admin';
  const canManage = canManageMembersRole(effectiveRole);

  const activeSpace =
    spaces.find((s) => s.key === activeSpaceKey) || schema.space;

  const loadMembers = async () => {
    if (!activeSpaceKey) return;
    setLoading(true);
    try {
      const res = await getSpaceMembers(activeSpaceKey);
      if (res.my_role) {
        setServerRole(currentUser.is_main_admin ? 'main_admin' : res.my_role);
      }
      if (res.main_admins && res.main_admins.length > 0) {
        setMainAdmins(res.main_admins);
      } else {
        setMainAdmins(DEFAULT_IMMUTABLE_MAIN_ADMINS);
      }
      setMembers(res.members || []);
    } catch {
      setMainAdmins(DEFAULT_IMMUTABLE_MAIN_ADMINS);
      setMembers([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (isOpen && activeSpaceKey) {
      setConfirmDeleteSpace(false);
      setInviteRole(isMainAdmin ? 'space_admin' : 'editor');
      if (!dlg.open) dlg.showModal();
      loadMembers();
    } else if (dlg.open) {
      dlg.close();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, activeSpaceKey, currentUser.id]);

  // Garante que Admin do Espaço nunca fique com space_admin selecionado no form
  useEffect(() => {
    if (!isMainAdmin && inviteRole === 'space_admin') {
      setInviteRole('editor');
    }
  }, [isMainAdmin, inviteRole]);

  const handleInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inviteEmail.trim() || !activeSpaceKey) return;
    setSubmitting(true);
    const safeRole: 'space_admin' | 'editor' | 'user' =
      !isMainAdmin && inviteRole === 'space_admin' ? 'editor' : inviteRole;
    const ok = await addSpaceMember(activeSpaceKey, {
      email: inviteEmail.trim().toLowerCase(),
      name: inviteName.trim() || undefined,
      space_role: safeRole,
    });
    setSubmitting(false);
    if (ok) {
      setInviteEmail('');
      setInviteName('');
      await loadMembers();
    }
  };

  const handleRoleChange = async (
    m: SpaceMember,
    nextRole: 'space_admin' | 'editor' | 'user'
  ) => {
    if (!activeSpaceKey) return;
    const ok = await updateSpaceMember(activeSpaceKey, m.id, nextRole);
    if (ok) {
      await loadMembers();
    }
  };

  const handleRemove = async (m: SpaceMember) => {
    if (!activeSpaceKey) return;
    const ok = await removeSpaceMember(activeSpaceKey, m.id);
    if (ok) {
      await loadMembers();
    }
  };

  const handleArchiveSpace = async () => {
    if (!activeSpaceKey || !isMainAdmin) return;
    const ok = await deleteSpace(activeSpaceKey);
    if (ok) {
      setConfirmDeleteSpace(false);
      setOpen(false);
    }
  };

  const myBadge = getSpaceRoleBadge(effectiveRole);

  return (
    <dialog
      ref={dialogRef}
      className="pm-dialog"
      aria-labelledby={titleId}
      onClose={() => setOpen(false)}
      onClick={(e) => {
        if (e.target === dialogRef.current) setOpen(false);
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
            gap: 8,
          }}
        >
          <ShieldCheck size={18} color="#A5A8E8" />
          Acessos &amp; Permissões do Espaço · {activeSpace?.name || activeSpaceKey} (
          {activeSpaceKey})
        </h1>
        <button
          type="button"
          className="pm-btn pm-btn-sm"
          aria-label="Fechar"
          title="Fechar"
          onClick={() => setOpen(false)}
        >
          <X size={14} />
        </button>
      </div>

      <div
        className="pm-dialog-bd"
        style={{ display: 'flex', flexDirection: 'column', gap: 16 }}
      >
        {/* Resumo do Papel Atual no Espaço */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 10,
            padding: '10px 14px',
            borderRadius: 10,
            background: 'var(--surface-2)',
            border: '1px solid var(--border)',
          }}
        >
          <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>
            Conectado como <strong style={{ color: 'var(--text)' }}>{currentUser.email}</strong>
          </div>
          <span
            style={{
              fontSize: 11,
              fontWeight: 700,
              padding: '3px 10px',
              borderRadius: 999,
              background: myBadge.bg,
              color: myBadge.fg,
              border: `1px solid ${myBadge.border}`,
            }}
          >
            Seu papel neste espaço: {myBadge.label}
          </span>
        </div>

        {/* 1. MAIN ADMINS GLOBAIS BLINDADOS (visível apenas para Admins do Espaço / Main Admins) */}
        {canManage && (
        <div
          className="pm-card"
          style={{ padding: '12px 16px', background: 'var(--surface-elevated)' }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              marginBottom: 10,
              gap: 8,
              flexWrap: 'wrap',
            }}
          >
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                fontSize: 11.5,
                fontWeight: 800,
                textTransform: 'uppercase',
                letterSpacing: 0.5,
                color: 'var(--text)',
              }}
            >
              <Lock size={13} color="#6467C1" />
              Main Admins Globais Blindados (Acesso Total a Todos os Espaços)
            </span>
            <span style={{ fontSize: 11, color: 'var(--muted)', fontWeight: 600 }}>
              Protegidos por governança imutável
            </span>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
              gap: 10,
            }}
          >
            {mainAdmins.map((adm) => (
              <div
                key={adm.email}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  padding: '9px 12px',
                  borderRadius: 10,
                  background: 'var(--surface)',
                  border: '1px solid var(--border)',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 9,
                    minWidth: 0,
                  }}
                >
                  <span
                    className="pm-avatar"
                    style={{
                      width: 28,
                      height: 28,
                      fontSize: 10.5,
                      background: getAvatarColor(adm.initials),
                    }}
                  >
                    {adm.initials}
                  </span>
                  <div style={{ minWidth: 0 }}>
                    <div
                      style={{
                        fontSize: 12.5,
                        fontWeight: 700,
                        color: 'var(--text)',
                      }}
                    >
                      {adm.name}
                    </div>
                    <div
                      style={{
                        fontSize: 11,
                        color: 'var(--muted)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {adm.email}
                    </div>
                  </div>
                </div>

                <span
                  style={{
                    flexShrink: 0,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    fontSize: 10,
                    fontWeight: 800,
                    padding: '3px 8px',
                    borderRadius: 999,
                    background: '#051235',
                    color: '#FFFFFF',
                    letterSpacing: 0.3,
                  }}
                >
                  <Lock size={10} />
                  MAIN ADMIN · Imutável
                </span>
              </div>
            ))}
          </div>
        </div>
        )}

        {/* 2. FORMULÁRIO DE CONVITE / PRÉ-DELEGAÇÃO POR E-MAIL CORPORATIVO */}
        {canManage ? (
          <form
            onSubmit={handleInvite}
            className="pm-card"
            style={{ padding: '14px 16px' }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                fontSize: 12.5,
                fontWeight: 700,
                marginBottom: 4,
                color: 'var(--text)',
              }}
            >
              <UserPlus size={14} color="#6467C1" />
              Convidar / Delegar por E-mail Corporativo
            </div>
            <div
              style={{
                fontSize: 11.5,
                color: 'var(--muted)',
                marginBottom: 12,
              }}
            >
              Mesmo que a pessoa ainda nunca tenha entrado, o vínculo neste espaço já fica
              ativo aguardando o login Google dela.
            </div>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: '1.35fr 0.95fr 1fr auto',
                gap: 10,
                alignItems: 'end',
              }}
            >
              <div>
                <label
                  style={{
                    display: 'block',
                    fontSize: 11,
                    fontWeight: 700,
                    color: 'var(--muted)',
                    marginBottom: 4,
                  }}
                >
                  E-mail (@grupopermaneo.com.br) *
                </label>
                <input
                  required
                  type="email"
                  autoComplete="email"
                  className="pm-input"
                  placeholder="larissa@grupopermaneo.com.br"
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                />
              </div>

              <div>
                <label
                  style={{
                    display: 'block',
                    fontSize: 11,
                    fontWeight: 700,
                    color: 'var(--muted)',
                    marginBottom: 4,
                  }}
                >
                  Nome (opcional)
                </label>
                <input
                  type="text"
                  className="pm-input"
                  placeholder="Ex.: Larissa"
                  value={inviteName}
                  onChange={(e) => setInviteName(e.target.value)}
                />
              </div>

              <div>
                <label
                  style={{
                    display: 'block',
                    fontSize: 11,
                    fontWeight: 700,
                    color: 'var(--muted)',
                    marginBottom: 4,
                  }}
                >
                  Papel no Espaço
                </label>
                <select
                  className="pm-select"
                  value={inviteRole}
                  onChange={(e) =>
                    setInviteRole(
                      e.target.value as 'space_admin' | 'editor' | 'user'
                    )
                  }
                >
                  {isMainAdmin && (
                    <option value="space_admin">
                      Admin do Espaço (Co-Owner)
                    </option>
                  )}
                  <option value="editor">Editor (Personaliza Espaço)</option>
                  <option value="user">User (Cria/Edita Cards &amp; Horas)</option>
                </select>
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="pm-btn pm-btn-primary"
              >
                {submitting ? 'Salvando...' : 'Conceder Acesso'}
              </button>
            </div>
          </form>
        ) : (
          <div
            style={{
              padding: '10px 14px',
              borderRadius: 10,
              background: '#EEF0FA',
              border: '1px solid #D8DCF2',
              color: '#3A4183',
              fontSize: 12,
              fontWeight: 600,
            }}
          >
            Modo consulta: apenas os <strong>Main Admins</strong> e os{' '}
            <strong>Admins deste Espaço (Co-Owners)</strong> podem adicionar ou
            alterar membros.
          </div>
        )}

        {/* 3. TABELA DE MEMBROS EXCLUSIVOS DESTE ESPAÇO */}
        <div>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              marginBottom: 8,
            }}
          >
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                fontSize: 12,
                fontWeight: 800,
                color: 'var(--text)',
              }}
            >
              <Users size={14} color="#6467C1" />
              Membros Delegados em {activeSpaceKey} ({members.length})
            </span>
          </div>

          <div
            style={{
              border: '1px solid var(--border)',
              borderRadius: 10,
              overflow: 'auto',
              background: 'var(--surface)',
            }}
          >
            <table className="pm-grid-table">
              <thead>
                <tr>
                  <th style={{ cursor: 'default' }}>Colaborador</th>
                  <th style={{ cursor: 'default' }}>E-mail Corporativo</th>
                  <th style={{ cursor: 'default' }}>Papel no Espaço</th>
                  <th style={{ cursor: 'default' }}>Concedido por</th>
                  {canManage && (
                    <th style={{ cursor: 'default', width: 88 }}>Ações</th>
                  )}
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr>
                    <td
                      colSpan={canManage ? 5 : 4}
                      style={{ textAlign: 'center', padding: 18, color: 'var(--muted)' }}
                    >
                      Carregando membros do espaço...
                    </td>
                  </tr>
                ) : members.length === 0 ? (
                  <tr>
                    <td
                      colSpan={canManage ? 5 : 4}
                      style={{ textAlign: 'center', padding: 18, color: 'var(--muted)' }}
                    >
                      Nenhum membro adicional delegado ainda neste espaço (além dos Main Admins).
                    </td>
                  </tr>
                ) : (
                  members.map((m) => {
                    const isTargetCoOwner = m.space_role === 'space_admin';
                    const lockedForSpaceAdmin = !isMainAdmin && isTargetCoOwner;
                    const badge = getSpaceRoleBadge(m.space_role);

                    return (
                      <tr key={m.id}>
                        <td>
                          <span
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 8,
                              fontWeight: 700,
                            }}
                          >
                            <span
                              className="pm-avatar"
                              style={{
                                width: 24,
                                height: 24,
                                fontSize: 9.5,
                                background: getAvatarColor(m.initials || 'GP'),
                              }}
                            >
                              {m.initials || 'GP'}
                            </span>
                            <span>{m.name || m.user_email.split('@')[0]}</span>
                          </span>
                        </td>
                        <td style={{ color: 'var(--muted)' }}>{m.user_email}</td>
                        <td>
                          {!canManage || lockedForSpaceAdmin ? (
                            <span
                              title={
                                lockedForSpaceAdmin
                                  ? 'Somente um Main Admin pode alterar ou revogar outro Co-Owner do Espaço'
                                  : undefined
                              }
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 5,
                                fontSize: 11,
                                fontWeight: 700,
                                padding: '3px 9px',
                                borderRadius: 999,
                                background: badge.bg,
                                color: badge.fg,
                                border: `1px solid ${badge.border}`,
                              }}
                            >
                              {lockedForSpaceAdmin && <Lock size={10} />}
                              {badge.label}
                            </span>
                          ) : (
                            <select
                              className="pm-select"
                              style={{
                                width: 205,
                                padding: '4px 8px',
                                fontSize: 12,
                                fontWeight: 700,
                              }}
                              value={m.space_role}
                              onChange={(e) =>
                                handleRoleChange(
                                  m,
                                  e.target.value as
                                    | 'space_admin'
                                    | 'editor'
                                    | 'user'
                                )
                              }
                            >
                              {isMainAdmin && (
                                <option value="space_admin">
                                  Admin do Espaço (Co-Owner)
                                </option>
                              )}
                              <option value="editor">Editor</option>
                              <option value="user">User</option>
                            </select>
                          )}
                        </td>
                        <td style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                          {m.granted_by || 'Main Admin'}
                        </td>
                        {canManage && (
                          <td>
                            <button
                              type="button"
                              disabled={lockedForSpaceAdmin}
                              className="pm-btn pm-btn-sm"
                              style={{
                                color: lockedForSpaceAdmin
                                  ? 'var(--muted)'
                                  : '#B91C1C',
                              }}
                              title={
                                lockedForSpaceAdmin
                                  ? 'Somente Main Admin pode revogar Co-Owner'
                                  : `Remover acesso de ${m.user_email}`
                              }
                              onClick={() => handleRemove(m)}
                            >
                              <Trash2 size={13} />
                            </button>
                          </td>
                        )}
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* 4. ZONA EXCLUSIVA MAIN ADMIN: ARQUIVAR ESPAÇO */}
        {isMainAdmin && spaces.length > 1 && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 10,
              paddingTop: 10,
              borderTop: '1px solid var(--border-subtle)',
            }}
          >
            <span style={{ fontSize: 11.5, color: 'var(--muted)' }}>
              Ação exclusiva Main Admin: arquivar o espaço{' '}
              <strong>{activeSpaceKey}</strong>.
            </span>
            {!confirmDeleteSpace ? (
              <button
                type="button"
                className="pm-btn pm-btn-sm"
                style={{ color: '#B91C1C' }}
                onClick={() => setConfirmDeleteSpace(true)}
              >
                <Trash2 size={13} /> Arquivar Espaço {activeSpaceKey}
              </button>
            ) : (
              <div style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}>
                <button
                  type="button"
                  className="pm-btn pm-btn-sm"
                  onClick={() => setConfirmDeleteSpace(false)}
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  className="pm-btn pm-btn-sm"
                  style={{
                    background: '#DC4C4C',
                    borderColor: '#DC4C4C',
                    color: '#FFFFFF',
                  }}
                  onClick={handleArchiveSpace}
                >
                  Confirmar Arquivamento
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </dialog>
  );
};
