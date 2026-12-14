import React, { useEffect, useRef, useState } from 'react';
import { Plus, ShieldAlert, ShieldCheck, X } from 'lucide-react';
import { api, ApiError } from '../api/client';
import { FALLBACK_AUDIT } from '../api/fallbackData';
import { useAppStore } from '../store/useAppStore';
import type { AuditEntry, Role, User } from '../types/contract';
import { formatDateTime, getAvatarColor } from '../utils/format';

export const AdminUsersModal: React.FC = () => {
  const isAdminModalOpen = useAppStore((s) => s.isAdminModalOpen);
  const setAdminModalOpen = useAppStore((s) => s.setAdminModalOpen);
  const currentUser = useAppStore((s) => s.currentUser);
  const usersDirectory = useAppStore((s) => s.usersDirectory);
  const isOfflineFallback = useAppStore((s) => s.isOfflineFallback);
  const refreshWorkspaceSilently = useAppStore((s) => s.refreshWorkspaceSilently);
  const pushToast = useAppStore((s) => s.pushToast);

  const dialogRef = useRef<HTMLDialogElement | null>(null);

  const [users, setUsers] = useState<User[]>([]);
  const [auditLog, setAuditLog] = useState<AuditEntry[]>([]);
  const [forbiddenMsg, setForbiddenMsg] = useState<string | null>(null);
  const [showAddForm, setShowAddForm] = useState(false);

  const [newName, setNewName] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newArea, setNewArea] = useState('Dados & IA');
  const [newRole, setNewRole] = useState<Role>('edit');

  const loadAdminData = async () => {
    setForbiddenMsg(null);
    if (isOfflineFallback) {
      if (currentUser.role !== 'admin') {
        setForbiddenMsg(
          `HTTP 403 Forbidden — Seu papel atual (${currentUser.role.toUpperCase()}) não possui permissão para /api/admin/users.`
        );
        return;
      }
      setUsers(usersDirectory);
      setAuditLog(FALLBACK_AUDIT);
      return;
    }

    try {
      const res = await api.getAdminUsers();
      setUsers(res.users);
      setAuditLog(res.audit_log);
    } catch (err) {
      if (err instanceof ApiError && (err.status === 403 || err.status === 401)) {
        setForbiddenMsg(`HTTP ${err.status}: ${err.message}`);
      } else {
        setForbiddenMsg('Erro ao carregar /api/admin/users');
      }
    }
  };

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (isAdminModalOpen) {
      if (!dlg.open) dlg.showModal();
      loadAdminData();
    } else if (dlg.open) {
      dlg.close();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAdminModalOpen, currentUser.id]);

  const handleRoleOrActiveChange = async (
    u: User,
    patch: { role?: Role; active?: boolean }
  ) => {
    if (isOfflineFallback) {
      const activeAdmins = users.filter(
        (x) => x.role === 'admin' && x.active !== false
      );
      if (
        u.role === 'admin' &&
        activeAdmins.length <= 1 &&
        ((patch.role && patch.role !== 'admin') || patch.active === false)
      ) {
        pushToast(
          'Trava Anti-Lockout: proibido rebaixar ou desativar o último ADMIN ativo!',
          'error'
        );
        return;
      }
      setUsers((prev) =>
        prev.map((x) => (x.id === u.id ? { ...x, ...patch } : x))
      );
      pushToast(`Permissão de ${u.name} atualizada.`, 'success');
      return;
    }

    try {
      await api.patchAdminUser(u.id, patch);
      await loadAdminData();
      await refreshWorkspaceSilently();
      pushToast(
        `RBAC atualizado para ${u.name} (registrado na auditoria).`,
        'success'
      );
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? `HTTP ${err.status}: ${err.message}`
          : 'Erro ao atualizar usuário';
      pushToast(msg, 'error');
    }
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim() || !newEmail.trim()) return;
    if (isOfflineFallback) {
      const initials = newName
        .trim()
        .split(/\s+/)
        .map((w) => w[0])
        .join('')
        .slice(0, 2)
        .toUpperCase();
      const created: User = {
        id: `usr_${Date.now()}`,
        name: newName.trim(),
        email: newEmail.trim(),
        initials,
        area: newArea,
        role: newRole,
        active: true,
      };
      setUsers((p) => [...p, created]);
      setNewName('');
      setNewEmail('');
      setShowAddForm(false);
      pushToast(`Colaborador ${created.name} adicionado!`, 'success');
      return;
    }

    try {
      await api.createAdminUser({
        name: newName.trim(),
        email: newEmail.trim(),
        area: newArea,
        role: newRole,
      });
      setNewName('');
      setNewEmail('');
      setShowAddForm(false);
      await loadAdminData();
      pushToast('Novo colaborador cadastrado no diretório RBAC!', 'success');
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? `HTTP ${err.status}: ${err.message}`
          : 'Erro ao criar colaborador';
      pushToast(msg, 'error');
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="pm-dialog"
      onClose={() => setAdminModalOpen(false)}
      onClick={(e) => {
        if (e.target === dialogRef.current) setAdminModalOpen(false);
      }}
    >
      <div className="pm-dialog-hd">
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <ShieldCheck size={18} color="#A5A8E8" />
          Administração de Usuários &amp; Matriz RBAC (/api/admin/users)
        </span>
        <button
          type="button"
          className="pm-btn pm-btn-sm"
          onClick={() => setAdminModalOpen(false)}
        >
          <X size={14} /> Fechar
        </button>
      </div>

      <div className="pm-dialog-bd">
        {forbiddenMsg ? (
          <div
            style={{
              padding: 20,
              borderRadius: 10,
              background: 'rgba(222, 111, 111, 0.14)',
              border: '1px solid rgba(222, 111, 111, 0.45)',
              display: 'flex',
              alignItems: 'center',
              gap: 14,
            }}
          >
            <ShieldAlert size={28} color="#de6f6f" />
            <div>
              <div style={{ fontWeight: 800, fontSize: 14.5, color: '#de6f6f' }}>
                Acesso Bloqueado pela Governança RBAC
              </div>
              <div style={{ fontSize: 13, marginTop: 4 }}>{forbiddenMsg}</div>
              <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 6 }}>
                Dica de homologação: alterne para <strong>Vinicius Pinheiro (admin)</strong>{' '}
                ou <strong>Claudio Brum (admin)</strong> no seletor do topo para administrar
                papéis.
              </div>
            </div>
          </div>
        ) : (
          <>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                marginBottom: 14,
                flexWrap: 'wrap',
                gap: 10,
              }}
            >
              <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>
                Perfis oficiais: <strong>viewer</strong> (leitura),{' '}
                <strong>edit</strong> (operação), <strong>manager</strong>{' '}
                (No-Code + homologação de horas) e <strong>admin</strong>{' '}
                (trava Anti-Lockout ativa).
              </div>
              <button
                type="button"
                className="pm-btn pm-btn-primary pm-btn-sm"
                onClick={() => setShowAddForm((v) => !v)}
              >
                <Plus size={14} /> Novo Colaborador
              </button>
            </div>

            {showAddForm && (
              <form
                onSubmit={handleCreateUser}
                className="pm-card"
                style={{
                  padding: 14,
                  marginBottom: 14,
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))',
                  gap: 10,
                  alignItems: 'end',
                }}
              >
                <div>
                  <label style={{ fontSize: 11, color: 'var(--muted)' }}>
                    Nome
                  </label>
                  <input
                    required
                    className="pm-input"
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    placeholder="Nome completo"
                  />
                </div>
                <div>
                  <label style={{ fontSize: 11, color: 'var(--muted)' }}>
                    E-mail Corporativo
                  </label>
                  <input
                    required
                    type="email"
                    className="pm-input"
                    value={newEmail}
                    onChange={(e) => setNewEmail(e.target.value)}
                    placeholder="nome@grupopermaneo.com.br"
                  />
                </div>
                <div>
                  <label style={{ fontSize: 11, color: 'var(--muted)' }}>
                    Área
                  </label>
                  <input
                    className="pm-input"
                    value={newArea}
                    onChange={(e) => setNewArea(e.target.value)}
                  />
                </div>
                <div>
                  <label style={{ fontSize: 11, color: 'var(--muted)' }}>
                    Papel RBAC
                  </label>
                  <select
                    className="pm-select"
                    value={newRole}
                    onChange={(e) => setNewRole(e.target.value as Role)}
                  >
                    <option value="viewer">viewer</option>
                    <option value="edit">edit</option>
                    <option value="manager">manager</option>
                    <option value="admin">admin</option>
                  </select>
                </div>
                <button type="submit" className="pm-btn pm-btn-primary">
                  Salvar
                </button>
              </form>
            )}

            <div
              style={{
                border: '1px solid var(--border)',
                borderRadius: 8,
                overflow: 'auto',
                marginBottom: 16,
              }}
            >
              <table className="pm-grid-table">
                <thead>
                  <tr>
                    <th style={{ cursor: 'default' }}>Colaborador</th>
                    <th style={{ cursor: 'default' }}>E-mail</th>
                    <th style={{ cursor: 'default' }}>Área</th>
                    <th style={{ cursor: 'default' }}>Papel RBAC</th>
                    <th style={{ cursor: 'default' }}>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {users.map((u) => {
                    const isActive = u.active !== false;
                    return (
                      <tr key={u.id}>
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
                                fontSize: 10,
                                background: getAvatarColor(u.initials),
                              }}
                            >
                              {u.initials}
                            </span>
                            {u.name}
                          </span>
                        </td>
                        <td style={{ color: 'var(--muted)' }}>{u.email}</td>
                        <td>{u.area}</td>
                        <td>
                          <select
                            className="pm-select"
                            style={{ width: 120, padding: '3px 7px', fontWeight: 700 }}
                            value={u.role}
                            onChange={(e) =>
                              handleRoleOrActiveChange(u, {
                                role: e.target.value as Role,
                              })
                            }
                          >
                            <option value="viewer">viewer</option>
                            <option value="edit">edit</option>
                            <option value="manager">manager</option>
                            <option value="admin">admin</option>
                          </select>
                        </td>
                        <td>
                          <button
                            type="button"
                            className={`pm-btn pm-btn-sm ${isActive ? 'pm-btn-sage-ghost' : 'pm-btn-bronze'}`}
                            onClick={() =>
                              handleRoleOrActiveChange(u, { active: !isActive })
                            }
                          >
                            {isActive ? '✓ Ativo' : 'Inativo'}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {auditLog.length > 0 && (
              <div>
                <div
                  style={{
                    fontSize: 11,
                    fontWeight: 800,
                    textTransform: 'uppercase',
                    letterSpacing: 0.6,
                    color: 'var(--muted)',
                    marginBottom: 6,
                  }}
                >
                  Trilha de Auditoria RBAC Recente
                </div>
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 5,
                    maxHeight: 130,
                    overflowY: 'auto',
                  }}
                >
                  {auditLog.slice(0, 8).map((a) => (
                    <div
                      key={a.id}
                      style={{
                        flexShrink: 0,
                        fontSize: 11.5,
                        padding: '5px 9px',
                        borderRadius: 6,
                        background: 'var(--surface-2)',
                        display: 'flex',
                        justifyContent: 'space-between',
                        gap: 8,
                      }}
                    >
                      <span>
                        <strong>{a.actor_name || 'Sistema'}</strong> ·{' '}
                        <code>{a.action}</code> {a.details || a.target || ''}
                      </span>
                      <span
                        className="tabular-nums"
                        style={{ color: 'var(--muted)' }}
                      >
                        {formatDateTime(a.created_at)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </dialog>
  );
};
