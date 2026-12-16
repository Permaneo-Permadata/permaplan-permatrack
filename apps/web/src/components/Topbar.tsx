import React from 'react';
import {
  LogOut,
  Moon,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Sun,
  Wand2,
  X,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import {
  canManageMembersRole,
  getSpaceRoleBadge,
  resolveEffectiveSpaceRole,
} from '../utils/format';
import { UserAvatar } from './UserAvatar';

export const Topbar: React.FC = () => {
  const globalSearch = useAppStore((s) => s.globalSearch);
  const setGlobalSearch = useAppStore((s) => s.setGlobalSearch);

  const currentUser = useAppStore((s) => s.currentUser);
  const spaces = useAppStore((s) => s.spaces);
  const activeSpaceKey = useAppStore((s) => s.activeSpaceKey);
  const schema = useAppStore((s) => s.schema);
  const activeView = useAppStore((s) => s.activeView);
  const setActiveView = useAppStore((s) => s.setActiveView);

  const theme = useAppStore((s) => s.theme);
  const toggleTheme = useAppStore((s) => s.toggleTheme);

  const openCreateModal = useAppStore((s) => s.openCreateModal);
  const isCopilotOpen = useAppStore((s) => s.isCopilotOpen);
  const setCopilotOpen = useAppStore((s) => s.setCopilotOpen);
  const setAiEpicModalOpen = useAppStore((s) => s.setAiEpicModalOpen);
  const setSpacePermissionsModalOpen = useAppStore(
    (s) => s.setSpacePermissionsModalOpen
  );
  const setLoginModalOpen = useAppStore((s) => s.setLoginModalOpen);
  const logout = useAppStore((s) => s.logout);

  const hasSpace = spaces.length > 0 && Boolean(activeSpaceKey);
  const effectiveRole = resolveEffectiveSpaceRole(
    currentUser,
    schema,
    spaces,
    activeSpaceKey
  );
  const roleBadge = getSpaceRoleBadge(effectiveRole);
  const canManageAccess = canManageMembersRole(effectiveRole);

  return (
    <header className="pm-topbar">
      <div className="pm-topbar-left">
        {hasSpace ? (
          <div className="pm-search-box">
            <Search size={15} className="pm-search-icon" />
            <input
              type="search"
              value={globalSearch}
              onChange={(e) => setGlobalSearch(e.target.value)}
              placeholder="Buscar ticket por código, título, épico, área ou responsável..."
              aria-label="Busca global de tickets"
            />
            {globalSearch && (
              <button
                type="button"
                className="pm-search-clear"
                onClick={() => setGlobalSearch('')}
                title="Limpar busca"
              >
                <X size={14} />
              </button>
            )}
          </div>
        ) : (
          <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--muted)' }}>
            PermaPlan · Google Workspace IAM
          </div>
        )}
      </div>

      <div className="pm-topbar-actions">
        {/* Conta Google Corporativa Conectada */}
        <div
          className="pm-role-switcher"
          title={`Conectado como ${currentUser.name} (${currentUser.email})`}
          style={{ padding: '4px 10px 4px 5px' }}
        >
          <UserAvatar
            name={currentUser.name}
            initials={currentUser.initials}
            avatarUrl={currentUser.avatar_url}
            size={24}
            fontSize={10}
          />
          <span
            style={{
              fontSize: 12,
              fontWeight: 600,
              color: 'var(--text)',
              maxWidth: 165,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {currentUser.name}
          </span>
          {hasSpace && (
            <span
              style={{
                fontSize: 9.5,
                fontWeight: 700,
                padding: '2px 7px',
                borderRadius: 999,
                background: roleBadge.bg,
                color: roleBadge.fg,
                border: `1px solid ${roleBadge.border}`,
              }}
            >
              {roleBadge.shortLabel}
            </span>
          )}
        </div>

        {hasSpace && (
          <>
            <button
              type="button"
              className="pm-btn pm-btn-primary"
              onClick={() => openCreateModal({})}
            >
              <Plus size={15} />
              <span>Criar Ticket</span>
            </button>

            <button
              type="button"
              className="pm-btn pm-btn-sage-ghost"
              onClick={() => setAiEpicModalOpen(true)}
              title="Planejar Épico e decompor Tasks com IA"
            >
              <Wand2 size={14} />
              <span className="pm-hide-compact">Planejar Épico IA</span>
            </button>

            <button
              type="button"
              className={`pm-btn ${isCopilotOpen ? 'pm-btn-indigo' : 'pm-btn-sage-ghost'}`}
              onClick={() => setCopilotOpen(!isCopilotOpen)}
            >
              <Sparkles size={14} />
              <span>Copiloto IA</span>
            </button>

            {canManageAccess ? (
              <button
                type="button"
                className={`pm-btn ${activeView === 'admin' ? 'pm-btn-indigo' : 'pm-btn-sage-ghost'}`}
                onClick={() => setActiveView('admin')}
                title="Abrir Painel Admin de Usuários, Espaços e Permissões"
              >
                <ShieldCheck size={15} />
                <span className="pm-hide-compact">Painel Admin</span>
              </button>
            ) : (
              <button
                type="button"
                className="pm-btn"
                onClick={() => setSpacePermissionsModalOpen(true)}
                title="Consultar membros deste Espaço"
              >
                <ShieldCheck size={15} />
                <span className="pm-hide-compact">Membros</span>
              </button>
            )}
          </>
        )}

        {import.meta.env.VITE_SSO_ONLY !== 'true' && (
          <button
            type="button"
            className="pm-btn pm-btn-sm"
            style={{ height: 36 }}
            onClick={() => setLoginModalOpen(true)}
            title="Trocar Conta Google Corporativa (@grupopermaneo.com.br)"
          >
            <RefreshCw size={13} />
            <span className="pm-hide-compact">Trocar Conta</span>
          </button>
        )}

        <button
          type="button"
          className="pm-btn pm-btn-icon"
          onClick={toggleTheme}
          title={
            theme === 'dark'
              ? 'Alternar para Modo Claro (Feedz Light)'
              : 'Alternar para Modo Escuro (Permaneo Navy)'
          }
          aria-label="Alternar tema Claro/Escuro"
        >
          {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
        </button>

        <button
          type="button"
          className="pm-btn pm-btn-icon"
          onClick={logout}
          title="Sair da conta Google atual"
          aria-label="Sair da sessão"
        >
          <LogOut size={15} />
        </button>
      </div>
    </header>
  );
};
