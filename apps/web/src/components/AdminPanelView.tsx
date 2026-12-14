import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Building,
  Building2,
  FolderPlus,
  History,
  Lock,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  UserPlus,
  Users,
} from 'lucide-react';
import { api, ApiError } from '../api/client';
import { useAppStore } from '../store/useAppStore';
import type {
  AuditEntry,
  OrgArea,
  OrgGroup,
  SpaceMember,
  User,
} from '../types/contract';
import {
  canManageMembersRole,
  formatDateTime,
  getAvatarColor,
  getSpaceRoleBadge,
  resolveEffectiveSpaceRole,
} from '../utils/format';
import { AdminAreasSection, AdminGroupsSection } from './AdminOrgSections';

type AdminTab = 'users' | 'spaces' | 'groups' | 'areas';
type UserStatusFilter = 'all' | 'active' | 'inactive' | 'unassigned';

const IMMUTABLE_MAIN_ADMIN_EMAILS = [
  'vinicius.pinheiro@grupopermaneo.com.br',
  'guilherme.pandur@grupopermaneo.com.br',
];

function isEmailMainAdmin(email?: string): boolean {
  const clean = (email || '').trim().toLowerCase();
  return IMMUTABLE_MAIN_ADMIN_EMAILS.includes(clean);
}

export const AdminPanelView: React.FC = () => {
  const currentUser = useAppStore((s) => s.currentUser);
  const spaces = useAppStore((s) => s.spaces);
  const activeSpaceKey = useAppStore((s) => s.activeSpaceKey);
  const schema = useAppStore((s) => s.schema);
  const switchSpace = useAppStore((s) => s.switchSpace);
  const setCreateSpaceModalOpen = useAppStore((s) => s.setCreateSpaceModalOpen);
  const getSpaceMembers = useAppStore((s) => s.getSpaceMembers);
  const addSpaceMember = useAppStore((s) => s.addSpaceMember);
  const updateSpaceMember = useAppStore((s) => s.updateSpaceMember);
  const removeSpaceMember = useAppStore((s) => s.removeSpaceMember);
  const deleteSpace = useAppStore((s) => s.deleteSpace);
  const bootstrap = useAppStore((s) => s.bootstrap);
  const pushToast = useAppStore((s) => s.pushToast);

  const isMainAdmin =
    Boolean(currentUser.is_main_admin) || isEmailMainAdmin(currentUser.email);

  const effectiveRole = resolveEffectiveSpaceRole(
    currentUser,
    schema,
    spaces,
    activeSpaceKey
  );
  const canAccessAdmin = isMainAdmin || canManageMembersRole(effectiveRole);

  const manageableSpaces = useMemo(() => {
    if (isMainAdmin) return spaces;
    return spaces.filter(
      (s) => s.my_role === 'space_admin' || s.my_role === 'main_admin'
    );
  }, [isMainAdmin, spaces]);

  const [subTab, setSubTab] = useState<AdminTab>(
    isMainAdmin ? 'users' : 'spaces'
  );
  const [selectedSpaceKey, setSelectedSpaceKey] = useState<string>(
    activeSpaceKey || manageableSpaces[0]?.key || ''
  );

  // Dados Globais (Main Admin)
  const [globalUsers, setGlobalUsers] = useState<User[]>([]);
  const [allMemberships, setAllMemberships] = useState<SpaceMember[]>([]);
  const [orgAreas, setOrgAreas] = useState<OrgArea[]>([]);
  const [orgGroups, setOrgGroups] = useState<OrgGroup[]>([]);
  const [auditLog, setAuditLog] = useState<AuditEntry[]>([]);
  const [loadingGlobal, setLoadingGlobal] = useState(false);
  const [syncingWorkspace, setSyncingWorkspace] = useState(false);

  // Dados do Espaço Selecionado (Main Admin ou Admin do Espaço)
  const [spaceMembers, setSpaceMembers] = useState<SpaceMember[]>([]);
  const [spaceMainAdmins, setSpaceMainAdmins] = useState<
    Pick<User, 'id' | 'name' | 'email' | 'initials'>[]
  >([]);
  const [loadingSpace, setLoadingSpace] = useState(false);

  // Filtros & Formulário de Todos os Usuários
  const [searchQuery, setSearchQuery] = useState('');
  const [areaFilter, setAreaFilter] = useState<string>('all');
  const [groupFilter, setGroupFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<UserStatusFilter>('all');
  const [showNewUserForm, setShowNewUserForm] = useState(false);
  const [newUserName, setNewUserName] = useState('');
  const [newUserEmail, setNewUserEmail] = useState('');
  const [newUserArea, setNewUserArea] = useState('Comercial');
  const [newUserInitialSpace, setNewUserInitialSpace] = useState<string>('');
  const [newUserInitialRole, setNewUserInitialRole] = useState<
    'space_admin' | 'editor' | 'user'
  >('space_admin');
  const [creatingUser, setCreatingUser] = useState(false);

  // Vínculo Rápido na Linha do Diretório Global
  const [quickLinkUserEmail, setQuickLinkUserEmail] = useState<string | null>(
    null
  );
  const [quickLinkSpaceKey, setQuickLinkSpaceKey] = useState<string>('');
  const [quickLinkRole, setQuickLinkRole] = useState<
    'space_admin' | 'editor' | 'user'
  >('user');

  // Formulário de Adição Individual + Adição de Grupo no Espaço Selecionado
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteName, setInviteName] = useState('');
  const [inviteArea, setInviteArea] = useState('');
  const [inviteRole, setInviteRole] = useState<
    'space_admin' | 'editor' | 'user'
  >(isMainAdmin ? 'space_admin' : 'editor');
  const [inviting, setInviting] = useState(false);

  const [spaceGroupGrantId, setSpaceGroupGrantId] = useState<string>('');
  const [spaceGroupGrantRole, setSpaceGroupGrantRole] = useState<
    'editor' | 'user'
  >('user');
  const [grantingGroupToSpace, setGrantingGroupToSpace] = useState(false);

  const [confirmDeleteSpaceKey, setConfirmDeleteSpaceKey] = useState<
    string | null
  >(null);
  const [showAuditDrawer, setShowAuditDrawer] = useState(false);

  useEffect(() => {
    if (!isMainAdmin && subTab !== 'spaces') {
      setSubTab('spaces');
    }
  }, [isMainAdmin, subTab]);

  useEffect(() => {
    if (!isMainAdmin && inviteRole === 'space_admin') {
      setInviteRole('editor');
    }
  }, [isMainAdmin, inviteRole]);

  useEffect(() => {
    if (
      manageableSpaces.length > 0 &&
      !manageableSpaces.some((s) => s.key === selectedSpaceKey)
    ) {
      setSelectedSpaceKey(manageableSpaces[0].key);
    }
  }, [manageableSpaces, selectedSpaceKey]);

  const loadGlobalDirectory = useCallback(async () => {
    if (!isMainAdmin) return;
    setLoadingGlobal(true);
    try {
      const res = await api.getAdminUsers();
      setGlobalUsers(res.users);
      setAllMemberships(res.memberships);
      setOrgAreas(res.areas);
      setOrgGroups(res.groups);
      setAuditLog(res.audit_log);
    } catch {
      // mantém estado atual
    } finally {
      setLoadingGlobal(false);
    }
  }, [isMainAdmin]);

  const loadSelectedSpaceMembers = useCallback(async () => {
    if (!selectedSpaceKey || !canAccessAdmin) return;
    setLoadingSpace(true);
    try {
      const res = await getSpaceMembers(selectedSpaceKey);
      if (res) {
        setSpaceMembers(res.members || []);
        setSpaceMainAdmins(
          res.main_admins && res.main_admins.length > 0
            ? res.main_admins
            : [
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
              ]
        );
      }
    } finally {
      setLoadingSpace(false);
    }
  }, [selectedSpaceKey, canAccessAdmin, getSpaceMembers]);

  useEffect(() => {
    loadGlobalDirectory();
  }, [loadGlobalDirectory, spaces.length]);

  useEffect(() => {
    loadSelectedSpaceMembers();
  }, [loadSelectedSpaceMembers]);

  // Mapa de e-mail -> lista de espaços vinculados
  const membershipsByEmail = useMemo(() => {
    const map = new Map<string, SpaceMember[]>();
    for (const m of allMemberships) {
      const key = (m.user_email || '').trim().toLowerCase();
      if (!key) continue;
      const list = map.get(key) || [];
      list.push(m);
      map.set(key, list);
    }
    return map;
  }, [allMemberships]);

  // Mapa de user_id -> grupos multidisciplinares em que participa
  const groupsByUserId = useMemo(() => {
    const map = new Map<string, OrgGroup[]>();
    for (const g of orgGroups) {
      for (const m of g.members || []) {
        const list = map.get(m.user_id) || [];
        list.push(g);
        map.set(m.user_id, list);
      }
    }
    return map;
  }, [orgGroups]);

  const globalMetrics = useMemo(() => {
    const total = globalUsers.length;
    const active = globalUsers.filter((u) => u.active !== false).length;
    const inactive = total - active;
    const unassigned = globalUsers.filter((u) => {
      if (isEmailMainAdmin(u.email)) return false;
      const list = membershipsByEmail.get(u.email.toLowerCase()) || [];
      return list.length === 0;
    }).length;
    return { total, active, inactive, unassigned };
  }, [globalUsers, membershipsByEmail]);

  const filteredGlobalUsers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return globalUsers.filter((u) => {
      const userMemberships =
        membershipsByEmail.get(u.email.toLowerCase()) || [];
      const userGroups = groupsByUserId.get(u.id) || [];
      const isActive = u.active !== false;

      if (statusFilter === 'active' && !isActive) return false;
      if (statusFilter === 'inactive' && isActive) return false;
      if (
        statusFilter === 'unassigned' &&
        (isEmailMainAdmin(u.email) || userMemberships.length > 0)
      ) {
        return false;
      }

      if (areaFilter !== 'all' && (u.area || 'Corporativo') !== areaFilter) {
        return false;
      }

      if (
        groupFilter !== 'all' &&
        !userGroups.some((g) => g.id === groupFilter)
      ) {
        return false;
      }

      if (!q) return true;
      return (
        u.name.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        (u.area || '').toLowerCase().includes(q) ||
        userGroups.some((g) => g.name.toLowerCase().includes(q)) ||
        userMemberships.some((m) => m.space_key.toLowerCase().includes(q))
      );
    });
  }, [
    globalUsers,
    membershipsByEmail,
    groupsByUserId,
    searchQuery,
    areaFilter,
    groupFilter,
    statusFilter,
  ]);

  const handleSyncWorkspace = async () => {
    if (!isMainAdmin || syncingWorkspace) return;
    setSyncingWorkspace(true);
    try {
      const res = await api.syncWorkspaceUsers();
      pushToast(
        `Diretório Workspace sincronizado (${res.total_fetched} contas: +${res.created} novas, ${res.updated} atualizadas).`,
        'success'
      );
      await Promise.all([loadGlobalDirectory(), bootstrap()]);
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? err.message
          : 'Falha ao sincronizar diretório Workspace';
      pushToast(msg, 'error');
    } finally {
      setSyncingWorkspace(false);
    }
  };

  const handleCreateGlobalUser = async (e: React.FormEvent) => {
    e.preventDefault();
    const emailClean = newUserEmail.trim().toLowerCase();
    if (!emailClean) return;
    setCreatingUser(true);
    try {
      const derivedName =
        newUserName.trim() ||
        emailClean
          .split('@')[0]
          .replace(/[._-]+/g, ' ')
          .replace(/\b\w/g, (c) => c.toUpperCase());

      await api.createAdminUser({
        name: derivedName,
        email: emailClean,
        area: newUserArea.trim() || 'Corporativo',
        role:
          newUserInitialSpace && newUserInitialRole === 'space_admin'
            ? 'manager'
            : newUserInitialSpace && newUserInitialRole === 'editor'
              ? 'edit'
              : 'viewer',
      });

      if (newUserInitialSpace) {
        await addSpaceMember(newUserInitialSpace, {
          email: emailClean,
          name: derivedName,
          area: newUserArea.trim() || 'Corporativo',
          space_role: newUserInitialRole,
        });
      }

      pushToast(
        newUserInitialSpace
          ? `${derivedName} cadastrado e vinculado ao espaço ${newUserInitialSpace}!`
          : `${derivedName} pré-cadastrado no diretório.`,
        'success'
      );
      setNewUserName('');
      setNewUserEmail('');
      setShowNewUserForm(false);
      await Promise.all([loadGlobalDirectory(), bootstrap()]);
    } catch (err) {
      const msg =
        err instanceof ApiError ? err.message : 'Erro ao cadastrar usuário';
      pushToast(msg, 'error');
    } finally {
      setCreatingUser(false);
    }
  };

  const handleInlineUserAreaChange = async (userObj: User, nextArea: string) => {
    try {
      await api.patchAdminUser(userObj.id, { area: nextArea });
      pushToast(
        `${userObj.name} alocado na Área "${nextArea}".`,
        'success'
      );
      await loadGlobalDirectory();
    } catch (err) {
      const msg =
        err instanceof ApiError ? err.message : 'Falha ao atualizar Área';
      pushToast(msg, 'error');
    }
  };

  const handleToggleActive = async (userObj: User) => {
    if (isEmailMainAdmin(userObj.email)) return;
    const nextActive = userObj.active === false;
    try {
      await api.patchAdminUser(userObj.id, { active: nextActive });
      pushToast(
        nextActive
          ? `Acesso de ${userObj.name} reativado.`
          : `Acesso de ${userObj.name} suspenso.`,
        'info'
      );
      await Promise.all([loadGlobalDirectory(), bootstrap()]);
    } catch (err) {
      const msg =
        err instanceof ApiError ? err.message : 'Falha ao atualizar status';
      pushToast(msg, 'error');
    }
  };

  const handleQuickAssignSpace = async (userObj: User) => {
    const targetSpace = quickLinkSpaceKey || spaces[0]?.key || '';
    if (!targetSpace) {
      pushToast('Crie um espaço primeiro antes de vincular usuários.', 'warning');
      return;
    }
    const ok = await addSpaceMember(targetSpace, {
      email: userObj.email,
      name: userObj.name,
      area: userObj.area,
      space_role: quickLinkRole,
    });
    if (ok) {
      setQuickLinkUserEmail(null);
      await Promise.all([loadGlobalDirectory(), loadSelectedSpaceMembers()]);
    }
  };

  const handleRevokeMembershipChip = async (m: SpaceMember) => {
    const ok = await removeSpaceMember(m.space_key, m.id);
    if (ok) {
      await Promise.all([loadGlobalDirectory(), loadSelectedSpaceMembers()]);
    }
  };

  const handleInviteToSpace = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inviteEmail.trim() || !selectedSpaceKey) return;
    setInviting(true);
    const safeRole: 'space_admin' | 'editor' | 'user' =
      !isMainAdmin && inviteRole === 'space_admin' ? 'editor' : inviteRole;
    const ok = await addSpaceMember(selectedSpaceKey, {
      email: inviteEmail.trim().toLowerCase(),
      name: inviteName.trim() || undefined,
      area: inviteArea.trim() || undefined,
      space_role: safeRole,
    });
    setInviting(false);
    if (ok) {
      setInviteEmail('');
      setInviteName('');
      setInviteArea('');
      await Promise.all([loadSelectedSpaceMembers(), loadGlobalDirectory()]);
    }
  };

  const handleGrantGroupInSpaceTab = async () => {
    const gid = spaceGroupGrantId || orgGroups[0]?.id || '';
    if (!gid || !selectedSpaceKey) return;
    setGrantingGroupToSpace(true);
    try {
      const res = await api.grantOrgGroupToSpace(
        gid,
        selectedSpaceKey,
        spaceGroupGrantRole
      );
      const grpName = orgGroups.find((g) => g.id === gid)?.name || 'Grupo';
      pushToast(
        `Grupo "${grpName}" liberado em ${selectedSpaceKey} (${res.granted_count} membros como ${spaceGroupGrantRole === 'editor' ? 'Editor' : 'User'}).`,
        'success'
      );
      await Promise.all([loadSelectedSpaceMembers(), loadGlobalDirectory()]);
    } catch (err) {
      pushToast(
        err instanceof ApiError
          ? err.message
          : 'Erro ao liberar grupo no espaço',
        'error'
      );
    } finally {
      setGrantingGroupToSpace(false);
    }
  };

  const handleSpaceMemberRoleChange = async (
    m: SpaceMember,
    nextRole: 'space_admin' | 'editor' | 'user'
  ) => {
    if (!selectedSpaceKey) return;
    const ok = await updateSpaceMember(selectedSpaceKey, m.id, nextRole);
    if (ok) {
      await Promise.all([loadSelectedSpaceMembers(), loadGlobalDirectory()]);
    }
  };

  const handleRemoveSpaceMember = async (m: SpaceMember) => {
    if (!selectedSpaceKey) return;
    const ok = await removeSpaceMember(selectedSpaceKey, m.id);
    if (ok) {
      await Promise.all([loadSelectedSpaceMembers(), loadGlobalDirectory()]);
    }
  };

  if (!canAccessAdmin) {
    return (
      <div className="pm-overview-wrap">
        <div
          className="pm-card"
          style={{
            padding: 32,
            display: 'flex',
            alignItems: 'center',
            gap: 16,
            maxWidth: 640,
            margin: '32px auto',
          }}
        >
          <ShieldAlert size={32} color="#DC4C4C" />
          <div>
            <h2 style={{ margin: 0, fontSize: 17 }}>
              Acesso Restrito aos Administradores
            </h2>
            <p style={{ margin: '6px 0 0', fontSize: 13, color: 'var(--muted)' }}>
              Apenas os <strong>Main Admins Globais</strong> (Vinicius Pinheiro e
              Guilherme Pandur) e os <strong>Admins de Espaço (Co-Owners)</strong>{' '}
              podem gerenciar usuários e permissões.
            </p>
          </div>
        </div>
      </div>
    );
  }

  const selectedSpaceObj = spaces.find((s) => s.key === selectedSpaceKey);

  return (
    <div className="pm-overview-wrap">
      <datalist id="admin-known-users-emails">
        {globalUsers.map((u) => (
          <option key={u.id} value={u.email}>
            {u.name} ({u.area})
          </option>
        ))}
      </datalist>

      {/* CABEÇALHO CLEAN ESTILO FEEDZ + GRUPO PERMANEO */}
      <div className="pm-track-hero">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              flexWrap: 'wrap',
            }}
          >
            <h2 style={{ margin: 0, fontSize: 18.5, fontWeight: 700 }}>
              Painel Admin · Governança Corporativa
            </h2>
            <span
              style={{
                fontSize: 11,
                fontWeight: 700,
                padding: '3px 10px',
                borderRadius: 999,
                background: isMainAdmin ? '#051235' : '#EEF0FA',
                color: isMainAdmin ? '#FFFFFF' : '#3A4183',
              }}
            >
              {isMainAdmin
                ? 'MAIN ADMIN GLOBAL'
                : `CO-OWNER · ${selectedSpaceKey}`}
            </span>
          </div>
          <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>
            {isMainAdmin
              ? 'Central unificada de Todos os Usuários (@grupopermaneo.com.br), Espaços, Grupos Multidisciplinares e Áreas/Setores.'
              : `Gerencie os Editores e Users autorizados no seu espaço (${selectedSpaceObj?.name || selectedSpaceKey}).`}
          </div>
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            flexWrap: 'wrap',
          }}
        >
          {isMainAdmin && (
            <>
              <button
                type="button"
                className="pm-btn"
                disabled={syncingWorkspace}
                onClick={handleSyncWorkspace}
                title="Sincronizar colaboradores ativos @grupopermaneo.com.br do diretório corporativo (Google Workspace / JumpCloud)"
              >
                <RefreshCw
                  size={14}
                  className={syncingWorkspace ? 'pm-spin' : undefined}
                />
                <span>
                  {syncingWorkspace
                    ? 'Sincronizando...'
                    : 'Sincronizar Workspace'}
                </span>
              </button>

              <button
                type="button"
                className="pm-btn pm-btn-primary"
                onClick={() => setCreateSpaceModalOpen(true)}
              >
                <FolderPlus size={14} />
                <span>+ Novo Espaço</span>
              </button>
            </>
          )}

          <button
            type="button"
            className="pm-btn pm-btn-icon"
            onClick={() => {
              loadGlobalDirectory();
              loadSelectedSpaceMembers();
            }}
            title="Recarregar dados"
            aria-label="Recarregar dados"
          >
            <RefreshCw
              size={15}
              className={loadingGlobal || loadingSpace ? 'pm-spin' : undefined}
            />
          </button>
        </div>
      </div>

      {/* BARRA DE 4 SEÇÕES (TABS ACESSÍVEIS EM LINHA ÚNICA) */}
      {isMainAdmin && (
        <div
          role="tablist"
          aria-label="Seções do Painel Admin"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            overflowX: 'auto',
            borderBottom: '1px solid var(--border)',
            paddingBottom: 0,
          }}
        >
          {(
            [
              {
                id: 'users' as AdminTab,
                label: 'Usuários',
                count: globalUsers.length,
                icon: <Users size={15} />,
              },
              {
                id: 'spaces' as AdminTab,
                label: 'Espaços',
                count: spaces.length,
                icon: <Building2 size={15} />,
              },
              {
                id: 'groups' as AdminTab,
                label: 'Grupos',
                count: orgGroups.length,
                icon: <Sparkles size={15} />,
              },
              {
                id: 'areas' as AdminTab,
                label: 'Áreas',
                count: orgAreas.length,
                icon: <Building size={15} />,
              },
            ] as const
          ).map((t) => {
            const active = subTab === t.id;
            return (
              <button
                key={t.id}
                id={`admin-tab-${t.id}`}
                role="tab"
                type="button"
                aria-selected={active}
                onClick={() => setSubTab(t.id)}
                style={{
                  flex: 'none',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '10px 16px',
                  background: 'transparent',
                  border: 'none',
                  borderBottom: active
                    ? '3px solid #6467C1'
                    : '3px solid transparent',
                  color: active ? '#051235' : 'var(--muted)',
                  fontWeight: 700,
                  fontSize: 13,
                  cursor: 'pointer',
                  fontFamily: 'inherit',
                }}
              >
                {t.icon}
                <span>Todos os {t.label === 'Áreas' ? 'Setores (Áreas)' : t.label}</span>
                <span
                  style={{
                    fontSize: 11,
                    padding: '1px 7px',
                    borderRadius: 999,
                    background: active ? '#EEF0FA' : 'var(--bg-subtle)',
                    color: active ? '#3A4183' : 'var(--muted)',
                  }}
                >
                  {t.count}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* =====================================================================
          SEÇÃO 1: TODOS OS USUÁRIOS (@grupopermaneo.com.br)
         ===================================================================== */}
      {isMainAdmin && subTab === 'users' && (
        <div
          role="tabpanel"
          aria-labelledby="admin-tab-users"
          style={{ display: 'flex', flexDirection: 'column', gap: 16 }}
        >
          {/* KPIs */}
          <div className="pm-kpi-grid">
            <div className="pm-kpi-card">
              <div className="pm-kpi-head">
                <span className="pm-kpi-label">Total de Usuários</span>
                <Users size={16} color="#6467C1" />
              </div>
              <div className="pm-kpi-value">{globalMetrics.total}</div>
              <div className="pm-kpi-foot">
                {globalMetrics.active} ativos · {globalMetrics.inactive} inativos
              </div>
            </div>

            <div className="pm-kpi-card">
              <div className="pm-kpi-head">
                <span className="pm-kpi-label">Todos os Espaços</span>
                <Building2 size={16} color="#051235" />
              </div>
              <div className="pm-kpi-value">{spaces.length}</div>
              <div className="pm-kpi-foot">
                {globalMetrics.unassigned} usuários aguardando vínculo
              </div>
            </div>

            <div className="pm-kpi-card">
              <div className="pm-kpi-head">
                <span className="pm-kpi-label">Grupos Multidisciplinares</span>
                <Sparkles size={16} color="#6467C1" />
              </div>
              <div className="pm-kpi-value">{orgGroups.length}</div>
              <div className="pm-kpi-foot">
                Mistura transversal de áreas / campanhas
              </div>
            </div>

            <div className="pm-kpi-card">
              <div className="pm-kpi-head">
                <span className="pm-kpi-label">Áreas / Setores</span>
                <Building size={16} color="#16A34A" />
              </div>
              <div className="pm-kpi-value">{orgAreas.length}</div>
              <div className="pm-kpi-foot">
                Lotação departamental de cada funcionário
              </div>
            </div>
          </div>

          {/* Barra de Busca, Filtro por Área, Filtro por Grupo e Status */}
          <div
            className="pm-card"
            style={{
              padding: '14px 16px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              flexWrap: 'wrap',
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                flexWrap: 'wrap',
                flex: '1 1 560px',
              }}
            >
              <div
                style={{
                  position: 'relative',
                  flex: '1 1 220px',
                  maxWidth: 320,
                  display: 'flex',
                  alignItems: 'center',
                }}
              >
                <Search
                  size={14}
                  style={{
                    position: 'absolute',
                    left: 11,
                    color: 'var(--muted)',
                    pointerEvents: 'none',
                  }}
                />
                <input
                  type="search"
                  className="pm-input"
                  style={{ paddingLeft: 34, width: '100%' }}
                  placeholder="Buscar por nome, e-mail, área ou grupo..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
              </div>

              <select
                className="pm-select"
                style={{ minWidth: 165 }}
                value={areaFilter}
                onChange={(e) => setAreaFilter(e.target.value)}
                aria-label="Filtrar usuários por Área"
              >
                <option value="all">Todas as Áreas ({orgAreas.length})</option>
                {orgAreas.map((a) => (
                  <option key={a.id} value={a.name}>
                    {a.name} ({a.member_count})
                  </option>
                ))}
              </select>

              <select
                className="pm-select"
                style={{ minWidth: 165 }}
                value={groupFilter}
                onChange={(e) => setGroupFilter(e.target.value)}
                aria-label="Filtrar usuários por Grupo"
              >
                <option value="all">Todos os Grupos ({orgGroups.length})</option>
                {orgGroups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name} ({g.member_count})
                  </option>
                ))}
              </select>

              <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                {(
                  [
                    { id: 'all', label: `Todos (${globalMetrics.total})` },
                    { id: 'active', label: `Ativos (${globalMetrics.active})` },
                    {
                      id: 'unassigned',
                      label: `Sem Espaço (${globalMetrics.unassigned})`,
                    },
                    {
                      id: 'inactive',
                      label: `Inativos (${globalMetrics.inactive})`,
                    },
                  ] as { id: UserStatusFilter; label: string }[]
                ).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    className={`pm-btn pm-btn-sm ${statusFilter === f.id ? 'pm-btn-indigo' : ''}`}
                    onClick={() => setStatusFilter(f.id)}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            <button
              type="button"
              className="pm-btn pm-btn-primary"
              onClick={() => setShowNewUserForm((v) => !v)}
            >
              <UserPlus size={14} />
              <span>
                {showNewUserForm ? 'Fechar Cadastro' : '+ Pré-Cadastrar Usuário'}
              </span>
            </button>
          </div>

          {/* Formulário de Pré-Cadastro */}
          {showNewUserForm && (
            <form
              onSubmit={handleCreateGlobalUser}
              className="pm-card"
              style={{
                padding: 18,
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(195px, 1fr))',
                gap: 12,
                alignItems: 'end',
                border: '1px solid #C7CBF0',
                background: '#FAFBFD',
              }}
            >
              <label className="pm-field-label">
                <span>E-mail Google Corporativo *</span>
                <input
                  type="email"
                  className="pm-input"
                  placeholder="nome.sobrenome@grupopermaneo.com.br"
                  value={newUserEmail}
                  onChange={(e) => setNewUserEmail(e.target.value)}
                  required
                />
              </label>

              <label className="pm-field-label">
                <span>Nome Completo</span>
                <input
                  type="text"
                  className="pm-input"
                  placeholder="Ex.: Colaborador Permaneo"
                  value={newUserName}
                  onChange={(e) => setNewUserName(e.target.value)}
                />
              </label>

              <label className="pm-field-label">
                <span>Área / Setor</span>
                <select
                  className="pm-select"
                  value={newUserArea}
                  onChange={(e) => setNewUserArea(e.target.value)}
                >
                  {orgAreas.map((a) => (
                    <option key={a.id} value={a.name}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </label>

              <label className="pm-field-label">
                <span>Espaço Inicial (Opcional)</span>
                <select
                  className="pm-select"
                  value={newUserInitialSpace}
                  onChange={(e) => setNewUserInitialSpace(e.target.value)}
                >
                  <option value="">Sem espaço por enquanto</option>
                  {spaces.map((s) => (
                    <option key={s.key} value={s.key}>
                      {s.key} — {s.name}
                    </option>
                  ))}
                </select>
              </label>

              {newUserInitialSpace && (
                <label className="pm-field-label">
                  <span>Papel no Espaço</span>
                  <select
                    className="pm-select"
                    value={newUserInitialRole}
                    onChange={(e) =>
                      setNewUserInitialRole(
                        e.target.value as 'space_admin' | 'editor' | 'user'
                      )
                    }
                  >
                    <option value="space_admin">
                      Admin do Espaço (Co-Owner)
                    </option>
                    <option value="editor">Editor (Personaliza Colunas)</option>
                    <option value="user">User (Opera Cards &amp; Horas)</option>
                  </select>
                </label>
              )}

              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="submit"
                  className="pm-btn pm-btn-primary"
                  style={{ width: '100%', justifyContent: 'center' }}
                  disabled={creatingUser || !newUserEmail.trim()}
                >
                  <UserPlus size={14} />
                  <span>{creatingUser ? 'Salvando...' : 'Salvar Usuário'}</span>
                </button>
              </div>
            </form>
          )}

          {/* Tabela Responsiva com Sticky Header */}
          <div className="pm-card" style={{ padding: 0, overflow: 'clip' }}>
            <div
              style={{
                padding: '10px 16px',
                borderBottom: '1px solid var(--border)',
                fontSize: 12,
                color: 'var(--muted)',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
              }}
            >
              <span>
                Exibindo <strong>{filteredGlobalUsers.length}</strong> de{' '}
                <strong>{globalUsers.length}</strong> colaboradores
              </span>
              <span>
                Altere a <strong>Área</strong> direto na linha ou vincule a{' '}
                <strong>Espaços</strong> e <strong>Grupos</strong>
              </span>
            </div>

            <div
              tabIndex={0}
              role="region"
              aria-label="Diretório Global de Colaboradores"
              style={{
                overflow: 'auto',
                maxBlockSize: 'min(580px, 70vh)',
                containerType: 'inline-size',
              }}
            >
              <table
                style={{
                  width: '100%',
                  borderCollapse: 'separate',
                  borderSpacing: 0,
                  fontSize: 12.5,
                }}
              >
                <thead
                  style={{
                    position: 'sticky',
                    insetBlockStart: 0,
                    zIndex: 2,
                    background: 'var(--bg-subtle)',
                  }}
                >
                  <tr
                    style={{
                      textAlign: 'left',
                      fontSize: 11,
                      fontWeight: 700,
                      color: 'var(--muted)',
                      textTransform: 'uppercase',
                      letterSpacing: '0.04em',
                    }}
                  >
                    <th
                      style={{
                        padding: '11px 16px',
                        borderBottom: '1px solid var(--border)',
                      }}
                    >
                      Colaborador
                    </th>
                    <th
                      style={{
                        padding: '11px 12px',
                        borderBottom: '1px solid var(--border)',
                      }}
                    >
                      Área (Setor)
                    </th>
                    <th
                      style={{
                        padding: '11px 12px',
                        borderBottom: '1px solid var(--border)',
                      }}
                    >
                      Grupos
                    </th>
                    <th
                      style={{
                        padding: '11px 12px',
                        borderBottom: '1px solid var(--border)',
                      }}
                    >
                      Espaços &amp; Permissões
                    </th>
                    <th
                      style={{
                        padding: '11px 16px',
                        borderBottom: '1px solid var(--border)',
                        textAlign: 'right',
                      }}
                    >
                      Conta
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {filteredGlobalUsers.length === 0 ? (
                    <tr>
                      <td
                        colSpan={5}
                        style={{
                          padding: 28,
                          textAlign: 'center',
                          color: 'var(--muted)',
                        }}
                      >
                        Nenhum colaborador encontrado para este filtro.
                      </td>
                    </tr>
                  ) : (
                    filteredGlobalUsers.map((u) => {
                      const lockedMain = isEmailMainAdmin(u.email);
                      const userSpaces =
                        membershipsByEmail.get(u.email.toLowerCase()) || [];
                      const userGroups = groupsByUserId.get(u.id) || [];
                      const isActive = u.active !== false;
                      const isQuickOpen = quickLinkUserEmail === u.email;

                      return (
                        <tr
                          key={u.id}
                          style={{
                            opacity: isActive ? 1 : 0.62,
                          }}
                        >
                          {/* Colaborador */}
                          <td
                            style={{
                              padding: '11px 16px',
                              borderBottom: '1px solid var(--border)',
                            }}
                          >
                            <div
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: 10,
                              }}
                            >
                              <span
                                className="pm-avatar"
                                style={{
                                  background: getAvatarColor(u.initials),
                                  width: 30,
                                  height: 30,
                                  fontSize: 11,
                                  flexShrink: 0,
                                }}
                              >
                                {u.initials}
                              </span>
                              <div style={{ minWidth: 0 }}>
                                <div
                                  style={{
                                    fontWeight: 700,
                                    color: 'var(--text)',
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: 6,
                                    flexWrap: 'wrap',
                                  }}
                                >
                                  <span>{u.name}</span>
                                  {lockedMain && (
                                    <span
                                      style={{
                                        fontSize: 9.5,
                                        padding: '1px 7px',
                                        borderRadius: 999,
                                        background: '#051235',
                                        color: '#FFFFFF',
                                      }}
                                    >
                                      MAIN ADMIN
                                    </span>
                                  )}
                                </div>
                                <div
                                  style={{
                                    fontSize: 11.5,
                                    color: 'var(--muted)',
                                  }}
                                >
                                  {u.email}
                                </div>
                              </div>
                            </div>
                          </td>

                          {/* Área / Setor Inline */}
                          <td
                            style={{
                              padding: '11px 12px',
                              borderBottom: '1px solid var(--border)',
                            }}
                          >
                            <select
                              className="pm-select"
                              style={{
                                height: 30,
                                fontSize: 12,
                                minWidth: 145,
                              }}
                              value={u.area || 'Corporativo'}
                              disabled={lockedMain}
                              aria-label={`Área de ${u.name}`}
                              onChange={(e) =>
                                handleInlineUserAreaChange(u, e.target.value)
                              }
                            >
                              {!orgAreas.some(
                                (a) => a.name === (u.area || 'Corporativo')
                              ) && (
                                <option value={u.area || 'Corporativo'}>
                                  {u.area || 'Corporativo'}
                                </option>
                              )}
                              {orgAreas.map((a) => (
                                <option key={a.id} value={a.name}>
                                  {a.name}
                                </option>
                              ))}
                            </select>
                          </td>

                          {/* Grupos Multidisciplinares */}
                          <td
                            style={{
                              padding: '11px 12px',
                              borderBottom: '1px solid var(--border)',
                            }}
                          >
                            {userGroups.length === 0 ? (
                              <span
                                style={{
                                  fontSize: 11.5,
                                  color: 'var(--muted)',
                                }}
                              >
                                —
                              </span>
                            ) : (
                              <div
                                style={{
                                  display: 'flex',
                                  flexWrap: 'wrap',
                                  gap: 5,
                                }}
                              >
                                {userGroups.map((g) => (
                                  <button
                                    key={g.id}
                                    type="button"
                                    onClick={() => setSubTab('groups')}
                                    style={{
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      gap: 5,
                                      fontSize: 11,
                                      fontWeight: 600,
                                      padding: '2px 8px',
                                      borderRadius: 999,
                                      background: '#EEF0FA',
                                      color: '#3A4183',
                                      border: '1px solid #D5D9F2',
                                      cursor: 'pointer',
                                      fontFamily: 'inherit',
                                    }}
                                  >
                                    <span
                                      style={{
                                        width: 6,
                                        height: 6,
                                        borderRadius: 999,
                                        background: g.color || '#6467C1',
                                      }}
                                    />
                                    <span>{g.name}</span>
                                  </button>
                                ))}
                              </div>
                            )}
                          </td>

                          {/* Espaços & Permissões */}
                          <td
                            style={{
                              padding: '11px 12px',
                              borderBottom: '1px solid var(--border)',
                            }}
                          >
                            {lockedMain ? (
                              <span
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 5,
                                  fontSize: 11.5,
                                  fontWeight: 600,
                                  color: '#051235',
                                  background: '#EEF0FA',
                                  padding: '3px 9px',
                                  borderRadius: 999,
                                }}
                              >
                                <Lock size={11} />
                                Acesso Total ({spaces.length} espaços)
                              </span>
                            ) : (
                              <div
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: 6,
                                  flexWrap: 'wrap',
                                }}
                              >
                                {userSpaces.map((m) => {
                                  const badge = getSpaceRoleBadge(m.space_role);
                                  return (
                                    <span
                                      key={m.id}
                                      style={{
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: 5,
                                        fontSize: 11,
                                        fontWeight: 700,
                                        padding: '2px 8px',
                                        borderRadius: 999,
                                        background: badge.bg,
                                        color: badge.fg,
                                        border: `1px solid ${badge.border}`,
                                      }}
                                    >
                                      <span>
                                        {m.space_key} · {badge.shortLabel}
                                      </span>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          handleRevokeMembershipChip(m)
                                        }
                                        title={`Remover de ${m.space_key}`}
                                        style={{
                                          border: 'none',
                                          background: 'transparent',
                                          color: badge.fg,
                                          cursor: 'pointer',
                                          padding: 0,
                                          fontSize: 12,
                                          lineHeight: 1,
                                          fontWeight: 800,
                                        }}
                                      >
                                        ×
                                      </button>
                                    </span>
                                  );
                                })}

                                {!isQuickOpen ? (
                                  <button
                                    type="button"
                                    className="pm-btn pm-btn-sm"
                                    style={{
                                      padding: '2px 8px',
                                      height: 24,
                                      fontSize: 11,
                                    }}
                                    onClick={() => {
                                      setQuickLinkUserEmail(u.email);
                                      setQuickLinkSpaceKey(
                                        spaces[0]?.key || ''
                                      );
                                      setQuickLinkRole('user');
                                    }}
                                  >
                                    <Plus size={11} />
                                    <span>Espaço</span>
                                  </button>
                                ) : (
                                  <div
                                    style={{
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      gap: 4,
                                      background: 'var(--bg-subtle)',
                                      padding: '3px 6px',
                                      borderRadius: 8,
                                      border: '1px solid var(--border)',
                                    }}
                                  >
                                    <select
                                      className="pm-select"
                                      style={{
                                        height: 24,
                                        fontSize: 11,
                                        padding: '0 6px',
                                      }}
                                      value={quickLinkSpaceKey}
                                      onChange={(e) =>
                                        setQuickLinkSpaceKey(e.target.value)
                                      }
                                    >
                                      {spaces.map((s) => (
                                        <option key={s.key} value={s.key}>
                                          {s.key}
                                        </option>
                                      ))}
                                    </select>
                                    <select
                                      className="pm-select"
                                      style={{
                                        height: 24,
                                        fontSize: 11,
                                        padding: '0 6px',
                                      }}
                                      value={quickLinkRole}
                                      onChange={(e) =>
                                        setQuickLinkRole(
                                          e.target.value as
                                            | 'space_admin'
                                            | 'editor'
                                            | 'user'
                                        )
                                      }
                                    >
                                      <option value="space_admin">
                                        Co-Owner
                                      </option>
                                      <option value="editor">Editor</option>
                                      <option value="user">User</option>
                                    </select>
                                    <button
                                      type="button"
                                      className="pm-btn pm-btn-primary pm-btn-sm"
                                      style={{
                                        height: 24,
                                        padding: '0 8px',
                                        fontSize: 11,
                                      }}
                                      onClick={() => handleQuickAssignSpace(u)}
                                    >
                                      OK
                                    </button>
                                    <button
                                      type="button"
                                      className="pm-btn pm-btn-sm"
                                      style={{
                                        height: 24,
                                        padding: '0 6px',
                                        fontSize: 11,
                                      }}
                                      onClick={() =>
                                        setQuickLinkUserEmail(null)
                                      }
                                    >
                                      ×
                                    </button>
                                  </div>
                                )}
                              </div>
                            )}
                          </td>

                          {/* Conta Ativo/Inativo */}
                          <td
                            style={{
                              padding: '11px 16px',
                              borderBottom: '1px solid var(--border)',
                              textAlign: 'right',
                            }}
                          >
                            {lockedMain ? (
                              <span
                                style={{
                                  fontSize: 11,
                                  fontWeight: 700,
                                  color: '#166534',
                                }}
                              >
                                Ativo (Fixo)
                              </span>
                            ) : (
                              <button
                                type="button"
                                className="pm-btn pm-btn-sm"
                                onClick={() => handleToggleActive(u)}
                                style={{
                                  background: isActive ? '#DCFCE7' : '#FEE2E2',
                                  color: isActive ? '#166534' : '#991B1B',
                                  borderColor: isActive ? '#86EFAC' : '#FCA5A5',
                                  fontWeight: 700,
                                  fontSize: 11,
                                }}
                              >
                                {isActive ? 'Ativo' : 'Inativo'}
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* =====================================================================
          SEÇÃO 2: TODOS OS ESPAÇOS & PERMISSÕES POR ESPAÇO
         ===================================================================== */}
      {(subTab === 'spaces' || !isMainAdmin) && (
        <div
          role="tabpanel"
          aria-labelledby="admin-tab-spaces"
          style={{ display: 'flex', flexDirection: 'column', gap: 16 }}
        >
          {/* Cards de Todos os Espaços */}
          {isMainAdmin && (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(295px, 1fr))',
                gap: 12,
              }}
            >
              {spaces.map((sp) => {
                const isSelected = sp.key === selectedSpaceKey;
                const spMembersCount = allMemberships.filter(
                  (m) => m.space_key === sp.key
                ).length;
                const coOwners = sp.co_owners || [];
                const confirmingDel = confirmDeleteSpaceKey === sp.key;

                return (
                  <div
                    key={sp.key}
                    className="pm-card"
                    onClick={() => setSelectedSpaceKey(sp.key)}
                    style={{
                      padding: 16,
                      cursor: 'pointer',
                      border: isSelected
                        ? '2px solid #6467C1'
                        : '1px solid var(--border)',
                      display: 'flex',
                      flexDirection: 'column',
                      justifyContent: 'space-between',
                      gap: 10,
                    }}
                  >
                    <div>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          marginBottom: 6,
                        }}
                      >
                        <span
                          style={{
                            fontSize: 11,
                            fontWeight: 800,
                            padding: '2px 8px',
                            borderRadius: 6,
                            background: isSelected ? '#6467C1' : '#051235',
                            color: '#FFFFFF',
                          }}
                        >
                          {sp.key}
                        </span>
                        <span style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                          {spMembersCount} membro(s) + 2 Main Admins
                        </span>
                      </div>
                      <h4 style={{ margin: '0 0 4px', fontSize: 14.5 }}>
                        {sp.name}
                      </h4>
                      <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                        {sp.description || 'Espaço corporativo isolado.'}
                      </div>
                      <div style={{ marginTop: 8, fontSize: 11.5 }}>
                        <strong>Co-Owners:</strong>{' '}
                        {coOwners.length > 0 ? (
                          <span style={{ color: '#3A4183', fontWeight: 600 }}>
                            {coOwners.join(', ')}
                          </span>
                        ) : (
                          <span style={{ color: 'var(--muted)' }}>
                            Nenhum delegado
                          </span>
                        )}
                      </div>
                    </div>

                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        paddingTop: 10,
                        borderTop: '1px solid var(--border)',
                      }}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        className="pm-btn pm-btn-sm"
                        onClick={() => {
                          setSelectedSpaceKey(sp.key);
                          switchSpace(sp.key);
                        }}
                      >
                        {isSelected ? 'Espaço em Edição' : 'Gerenciar Membros'}
                      </button>

                      {!confirmingDel ? (
                        <button
                          type="button"
                          className="pm-btn pm-btn-sm"
                          style={{ color: '#DC4C4C' }}
                          onClick={() => setConfirmDeleteSpaceKey(sp.key)}
                        >
                          <Trash2 size={12} />
                          <span>Excluir</span>
                        </button>
                      ) : (
                        <div style={{ display: 'flex', gap: 4 }}>
                          <button
                            type="button"
                            className="pm-btn pm-btn-sm"
                            style={{
                              background: '#DC4C4C',
                              color: '#FFF',
                              borderColor: '#DC4C4C',
                            }}
                            onClick={async () => {
                              await deleteSpace(sp.key);
                              setConfirmDeleteSpaceKey(null);
                              await loadGlobalDirectory();
                            }}
                          >
                            Confirmar
                          </button>
                          <button
                            type="button"
                            className="pm-btn pm-btn-sm"
                            onClick={() => setConfirmDeleteSpaceKey(null)}
                          >
                            Cancelar
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Seletor de Espaço para Co-Owners + Concessão Rápida por Grupo */}
          <div
            className="pm-card"
            style={{
              padding: '14px 18px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              flexWrap: 'wrap',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <ShieldCheck size={18} color="#6467C1" />
              <span style={{ fontSize: 13.5, fontWeight: 700 }}>
                Permissões do Espaço:
              </span>
              <select
                className="pm-select"
                style={{ minWidth: 250, fontWeight: 600 }}
                value={selectedSpaceKey}
                onChange={(e) => setSelectedSpaceKey(e.target.value)}
              >
                {manageableSpaces.map((sp) => (
                  <option key={sp.key} value={sp.key}>
                    {sp.key} — {sp.name}
                  </option>
                ))}
              </select>
            </div>

            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                flexWrap: 'wrap',
              }}
            >
              {isMainAdmin && orgGroups.length > 0 && (
                <div
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    background: 'var(--bg-subtle)',
                    padding: '4px 8px',
                    borderRadius: 8,
                    border: '1px solid var(--border)',
                  }}
                >
                  <Sparkles size={13} color="#6467C1" />
                  <select
                    className="pm-select"
                    style={{ height: 28, fontSize: 12 }}
                    value={spaceGroupGrantId || orgGroups[0]?.id || ''}
                    onChange={(e) => setSpaceGroupGrantId(e.target.value)}
                    aria-label="Escolher grupo multidisciplinar"
                  >
                    {orgGroups.map((g) => (
                      <option key={g.id} value={g.id}>
                        Grupo: {g.name} ({g.member_count})
                      </option>
                    ))}
                  </select>
                  <select
                    className="pm-select"
                    style={{ height: 28, fontSize: 12 }}
                    value={spaceGroupGrantRole}
                    onChange={(e) =>
                      setSpaceGroupGrantRole(
                        e.target.value as 'editor' | 'user'
                      )
                    }
                  >
                    <option value="user">User</option>
                    <option value="editor">Editor</option>
                  </select>
                  <button
                    type="button"
                    className="pm-btn pm-btn-indigo pm-btn-sm"
                    disabled={grantingGroupToSpace}
                    onClick={handleGrantGroupInSpaceTab}
                  >
                    {grantingGroupToSpace ? 'Liberando...' : '+ Liberar Grupo'}
                  </button>
                </div>
              )}

              {isMainAdmin && (
                <button
                  type="button"
                  className="pm-btn pm-btn-sm"
                  onClick={() => setShowAuditDrawer((v) => !v)}
                >
                  <History size={13} />
                  <span>
                    {showAuditDrawer
                      ? 'Ocultar Auditoria'
                      : `Auditoria (${auditLog.length})`}
                  </span>
                </button>
              )}
            </div>
          </div>

          {/* Formulário Individual de Convite / Pré-Delegação no Espaço */}
          <form
            onSubmit={handleInviteToSpace}
            className="pm-card"
            style={{
              padding: 16,
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(195px, 1fr))',
              gap: 12,
              alignItems: 'end',
            }}
          >
            <label className="pm-field-label">
              <span>E-mail Corporativo (@grupopermaneo.com.br) *</span>
              <input
                type="email"
                list="admin-known-users-emails"
                className="pm-input"
                placeholder="nome.sobrenome@grupopermaneo.com.br"
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                required
              />
            </label>

            <label className="pm-field-label">
              <span>Nome (Opcional se já existir)</span>
              <input
                type="text"
                className="pm-input"
                placeholder="Nome do colaborador"
                value={inviteName}
                onChange={(e) => setInviteName(e.target.value)}
              />
            </label>

            <label className="pm-field-label">
              <span>Papel em {selectedSpaceKey} *</span>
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
                <option value="editor">Editor (Personaliza Status/Colunas)</option>
                <option value="user">User (Opera Cards &amp; Horas)</option>
              </select>
            </label>

            <button
              type="submit"
              className="pm-btn pm-btn-primary"
              style={{ justifyContent: 'center' }}
              disabled={inviting || !inviteEmail.trim() || !selectedSpaceKey}
            >
              <UserPlus size={14} />
              <span>
                {inviting ? 'Salvando...' : 'Conceder Permissão no Espaço'}
              </span>
            </button>
          </form>

          {/* Tabela de Membros do Espaço Selecionado */}
          <div className="pm-card" style={{ padding: 0, overflow: 'clip' }}>
            <div
              style={{
                padding: '10px 16px',
                background: '#EEF0FA',
                borderBottom: '1px solid #D5D9F2',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                flexWrap: 'wrap',
                fontSize: 12,
                color: '#3A4183',
              }}
            >
              <span>
                <Lock size={12} style={{ marginRight: 5 }} />
                <strong>Main Admins Imutáveis</strong> com acesso nativo a{' '}
                {selectedSpaceKey}:
              </span>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {spaceMainAdmins.map((adm) => (
                  <span
                    key={adm.email}
                    style={{
                      background: '#FFFFFF',
                      padding: '2px 8px',
                      borderRadius: 999,
                      fontWeight: 700,
                      fontSize: 11,
                      color: '#051235',
                    }}
                  >
                    {adm.name} ({adm.email})
                  </span>
                ))}
              </div>
            </div>

            <div style={{ overflowX: 'auto' }}>
              <table
                style={{
                  width: '100%',
                  borderCollapse: 'collapse',
                  fontSize: 12.5,
                }}
              >
                <thead>
                  <tr
                    style={{
                      background: 'var(--bg-subtle)',
                      borderBottom: '1px solid var(--border)',
                      textAlign: 'left',
                      fontSize: 11,
                      fontWeight: 700,
                      color: 'var(--muted)',
                      textTransform: 'uppercase',
                    }}
                  >
                    <th style={{ padding: '10px 16px' }}>Membro</th>
                    <th style={{ padding: '10px 12px' }}>Papel no Espaço</th>
                    <th style={{ padding: '10px 12px' }}>Concedido por</th>
                    <th style={{ padding: '10px 16px', textAlign: 'right' }}>
                      Ações
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {spaceMembers.length === 0 ? (
                    <tr>
                      <td
                        colSpan={4}
                        style={{
                          padding: 24,
                          textAlign: 'center',
                          color: 'var(--muted)',
                        }}
                      >
                        Nenhum membro delegado neste espaço além dos Main Admins.
                      </td>
                    </tr>
                  ) : (
                    spaceMembers.map((m) => {
                      const badge = getSpaceRoleBadge(m.space_role);
                      const targetProtected =
                        isEmailMainAdmin(m.user_email) ||
                        (!isMainAdmin && m.space_role === 'space_admin');

                      return (
                        <tr
                          key={m.id}
                          style={{ borderBottom: '1px solid var(--border)' }}
                        >
                          <td style={{ padding: '10px 16px' }}>
                            <div
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: 10,
                              }}
                            >
                              <span
                                className="pm-avatar"
                                style={{
                                  background: getAvatarColor(
                                    m.initials || 'US'
                                  ),
                                  width: 28,
                                  height: 28,
                                  fontSize: 10.5,
                                }}
                              >
                                {m.initials || 'US'}
                              </span>
                              <div>
                                <div style={{ fontWeight: 700 }}>
                                  {m.name || m.user_email}
                                </div>
                                <div
                                  style={{
                                    fontSize: 11.5,
                                    color: 'var(--muted)',
                                  }}
                                >
                                  {m.user_email}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td style={{ padding: '10px 12px' }}>
                            {targetProtected ? (
                              <span
                                style={{
                                  fontSize: 11,
                                  fontWeight: 700,
                                  padding: '3px 9px',
                                  borderRadius: 999,
                                  background: badge.bg,
                                  color: badge.fg,
                                  border: `1px solid ${badge.border}`,
                                }}
                              >
                                {badge.label}
                              </span>
                            ) : (
                              <select
                                className="pm-select"
                                style={{
                                  height: 30,
                                  fontSize: 12,
                                  fontWeight: 600,
                                }}
                                value={m.space_role}
                                onChange={(e) =>
                                  handleSpaceMemberRoleChange(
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
                          <td
                            style={{
                              padding: '10px 12px',
                              fontSize: 12,
                              color: 'var(--muted)',
                            }}
                          >
                            {m.granted_by || 'Main Admin'}
                          </td>
                          <td
                            style={{ padding: '10px 16px', textAlign: 'right' }}
                          >
                            {targetProtected ? (
                              <Lock size={13} color="var(--muted)" />
                            ) : (
                              <button
                                type="button"
                                className="pm-btn pm-btn-sm"
                                style={{ color: '#DC4C4C' }}
                                onClick={() => handleRemoveSpaceMember(m)}
                              >
                                <Trash2 size={12} />
                                <span>Remover</span>
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Auditoria RBAC Opcional */}
          {isMainAdmin && showAuditDrawer && (
            <div className="pm-card" style={{ padding: 0, overflow: 'clip' }}>
              <div
                style={{
                  padding: '12px 16px',
                  borderBottom: '1px solid var(--border)',
                  fontWeight: 700,
                  fontSize: 13.5,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                }}
              >
                <History size={15} color="#6467C1" />
                <span>Trilha de Auditoria RBAC ({auditLog.length})</span>
              </div>
              <div style={{ maxHeight: 300, overflowY: 'auto' }}>
                <table
                  style={{
                    width: '100%',
                    borderCollapse: 'collapse',
                    fontSize: 12,
                  }}
                >
                  <tbody>
                    {auditLog.map((entry) => (
                      <tr
                        key={entry.id}
                        style={{ borderBottom: '1px solid var(--border)' }}
                      >
                        <td
                          style={{
                            padding: '8px 16px',
                            whiteSpace: 'nowrap',
                            color: 'var(--muted)',
                          }}
                        >
                          {formatDateTime(entry.created_at)}
                        </td>
                        <td style={{ padding: '8px 12px', fontWeight: 600 }}>
                          {entry.actor_name || 'Main Admin'}
                        </td>
                        <td style={{ padding: '8px 12px' }}>
                          <code>{entry.action}</code>
                        </td>
                        <td
                          style={{ padding: '8px 16px', color: 'var(--muted)' }}
                        >
                          {entry.details}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* =====================================================================
          SEÇÃO 3: TODOS OS GRUPOS MULTIDISCIPLINARES
         ===================================================================== */}
      {isMainAdmin && subTab === 'groups' && (
        <div role="tabpanel" aria-labelledby="admin-tab-groups">
          <AdminGroupsSection
            groups={orgGroups}
            areas={orgAreas}
            users={globalUsers}
            spaces={spaces}
            onRefresh={loadGlobalDirectory}
            pushToast={pushToast}
          />
        </div>
      )}

      {/* =====================================================================
          SEÇÃO 4: TODAS AS ÁREAS / SETORES ORGANIZACIONAIS
         ===================================================================== */}
      {isMainAdmin && subTab === 'areas' && (
        <div role="tabpanel" aria-labelledby="admin-tab-areas">
          <AdminAreasSection
            areas={orgAreas}
            users={globalUsers}
            onRefresh={loadGlobalDirectory}
            pushToast={pushToast}
          />
        </div>
      )}
    </div>
  );
};
