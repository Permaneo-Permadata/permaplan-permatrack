import React from 'react';
import {
  Coins,
  LogOut,
  Moon,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Sun,
  X,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import {
  canManageMembersRole,
  getAvatarColor,
  getSpaceRoleBadge,
  resolveEffectiveSpaceRole,
} from '../utils/format';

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
  const setSpacePermissionsModalOpen = useAppStore(
    (s) => s.setSpacePermissionsModalOpen
  );
  const setLoginModalOpen = useAppStore((s) => s.setLoginModalOpen);
  const setFinOpsModalOpen = useAppStore((s) => s.setFinOpsModalOpen);
  const loadFinOpsStatus = useAppStore((s) => s.loadFinOpsStatus);
  const finopsStatus = useAppStore((s) => s.finopsStatus);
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

  const spend24h = Number(finopsStatus?.spend_24h_usd ?? 0);
  const cap24h = Number(finopsStatus?.max_cost_usd_24h ?? 5.0);
  const finopsRatio = cap24h > 0 ? spend24h / cap24h : 0;
  const finopsTone =
    finopsStatus?.budget_exceeded || finopsRatio >= 1
      ? {
          bg: '#FEE2E2',
          fg: '#991B1B',
          border: '#FECACA',
          dot: '#DC4C4C',
        }
      : finopsRatio >= 0.75
        ? {
            bg: '#FEF3C7',
            fg: '#92400E',
            border: '#FDE68A',
            dot: '#D99B26',
          }
        : {
            bg: '#DCFCE7',
            fg: '#15803D',
            border: '#BBF7D0',
            dot: '#22A06B',
          };

  return (
    <header className="pm-topbar">
      <div className="pm-topbar-left" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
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
        {/* Pill FinOps 24h (abre modal <dialog> FinOps & Hardening) */}
        <button
          type="button"
          onClick={() => {
            setFinOpsModalOpen(true);
            void loadFinOpsStatus();
          }}
          title={`FinOps IA 24h · Gasto exato: US$ ${spend24h.toFixed(4)} / Teto: US$ ${cap24h.toFixed(2)} (${finopsStatus?.calls_24h ?? 0} chamadas). Clique para configurar e ver Hardening.`}
          className="tabular-nums"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            height: 32,
            padding: '0 10px',
            borderRadius: 999,
            background: finopsTone.bg,
            color: finopsTone.fg,
            border: `1px solid ${finopsTone.border}`,
            fontSize: 11.5,
            fontWeight: 700,
            cursor: 'pointer',
            whiteSpace: 'nowrap',
            fontFamily: 'inherit',
          }}
        >
          <span
            style={{
              width: 7,
              height: 7,
              borderRadius: '50%',
              background: finopsTone.dot,
              flexShrink: 0,
            }}
          />
          <Coins size={12} />
          <span>
            FinOps 24h: US$ {spend24h.toFixed(2)} / US$ {cap24h.toFixed(2)}
          </span>
        </button>

        {/* Conta Google Corporativa Conectada */}
        <div
          className="pm-role-switcher"
          title={`Conectado como ${currentUser.name} (${currentUser.email})`}
          style={{ padding: '4px 10px 4px 5px' }}
        >
          <span
            className="pm-avatar"
            style={{
              background: getAvatarColor(currentUser.initials),
              width: 24,
              height: 24,
              fontSize: 10,
            }}
          >
            {currentUser.initials}
          </span>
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
              className={`pm-btn ${isCopilotOpen ? 'pm-btn-indigo' : 'pm-btn-sage-ghost'}`}
              onClick={() => setCopilotOpen(!isCopilotOpen)}
              title="Copiloto IA · Chat Agêntico, Ações e Planejamento de Épicos"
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
