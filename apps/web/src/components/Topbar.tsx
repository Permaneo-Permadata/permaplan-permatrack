import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ChevronDown,
  Coins,
  LogOut,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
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
  getSpaceRoleBadge,
  resolveEffectiveSpaceRole,
} from '../utils/format';
import { UserAvatar } from './UserAvatar';

interface TopbarProps {
  sidebarCollapsed?: boolean;
  onToggleSidebar?: () => void;
}

export const Topbar: React.FC<TopbarProps> = ({
  sidebarCollapsed = false,
  onToggleSidebar,
}) => {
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

  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const accountMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!accountMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (
        accountMenuRef.current &&
        !accountMenuRef.current.contains(e.target as Node)
      ) {
        setAccountMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAccountMenuOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [accountMenuOpen]);

  const hasSpace = spaces.length > 0 && Boolean(activeSpaceKey);
  const effectiveRole = resolveEffectiveSpaceRole(
    currentUser,
    schema,
    spaces,
    activeSpaceKey
  );
  const roleBadge = getSpaceRoleBadge(effectiveRole);
  const canManageAccess = canManageMembersRole(effectiveRole);
  const firstName = (currentUser.name || 'Conta').split(' ')[0];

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
      <div className="pm-topbar-left">
        {onToggleSidebar && (
          <button
            type="button"
            className="pm-btn pm-btn-icon pm-sidebar-toggle-btn"
            onClick={onToggleSidebar}
            title={
              sidebarCollapsed
                ? 'Expandir barra lateral'
                : 'Recolher barra lateral para ampliar área do quadro'
            }
            aria-label={
              sidebarCollapsed
                ? 'Expandir barra lateral'
                : 'Recolher barra lateral'
            }
          >
            {sidebarCollapsed ? (
              <PanelLeftOpen size={15} />
            ) : (
              <PanelLeftClose size={15} />
            )}
          </button>
        )}

        {hasSpace ? (
          <div className="pm-search-box">
            <Search size={14} className="pm-search-icon" />
            <input
              type="search"
              value={globalSearch}
              onChange={(e) => setGlobalSearch(e.target.value)}
              placeholder="Buscar ticket, épico ou responsável..."
              aria-label="Busca global de tickets"
            />
            {globalSearch && (
              <button
                type="button"
                className="pm-search-clear"
                onClick={() => setGlobalSearch('')}
                title="Limpar busca"
              >
                <X size={13} />
              </button>
            )}
          </div>
        ) : (
          <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--muted)' }}>
            PermaPlan · Google Workspace IAM
          </div>
        )}
      </div>

      <div className="pm-topbar-actions">
        {/* Pill FinOps 24h compacto (abre modal FinOps & Hardening) */}
        <button
          type="button"
          onClick={() => {
            setFinOpsModalOpen(true);
            void loadFinOpsStatus();
          }}
          title={`FinOps IA 24h · Gasto exato: US$ ${spend24h.toFixed(4)} / Teto: US$ ${cap24h.toFixed(2)} (${finopsStatus?.calls_24h ?? 0} chamadas). Clique para configurar.`}
          className="pm-finops-pill tabular-nums"
          style={{
            background: finopsTone.bg,
            color: finopsTone.fg,
            border: `1px solid ${finopsTone.border}`,
          }}
        >
          <span
            style={{
              width: 6,
              height: 6,
              borderRadius: '50%',
              background: finopsTone.dot,
              flexShrink: 0,
            }}
          />
          <Coins size={12} />
          <span>
            US$ {spend24h.toFixed(2)}/{cap24h.toFixed(0)}
          </span>
        </button>

        {hasSpace && (
          <>
            <button
              type="button"
              className="pm-btn pm-btn-primary pm-btn-sm"
              onClick={() => openCreateModal({})}
            >
              <Plus size={14} />
              <span>Criar Ticket</span>
            </button>

            <button
              type="button"
              className={`pm-btn pm-btn-sm ${isCopilotOpen ? 'pm-btn-indigo' : 'pm-btn-sage-ghost'}`}
              onClick={() => setCopilotOpen(!isCopilotOpen)}
              title="Copiloto IA · Chat Agêntico, Ações e Planejamento de Épicos"
            >
              <Sparkles size={13} />
              <span>Copiloto IA</span>
            </button>

            {canManageAccess ? (
              <button
                type="button"
                className={`pm-btn pm-btn-sm ${activeView === 'admin' ? 'pm-btn-indigo' : 'pm-btn-sage-ghost'}`}
                onClick={() => setActiveView('admin')}
                title="Abrir Painel Admin de Usuários, Espaços e Permissões"
              >
                <ShieldCheck size={14} />
                <span className="pm-hide-compact">Admin</span>
              </button>
            ) : (
              <button
                type="button"
                className="pm-btn pm-btn-sm"
                onClick={() => setSpacePermissionsModalOpen(true)}
                title="Consultar membros deste Espaço"
              >
                <ShieldCheck size={14} />
                <span className="pm-hide-compact">Membros</span>
              </button>
            )}
          </>
        )}

        {/* Menu Compacto da Conta (Avatar + Trocar Conta + Tema + Sair) */}
        <div className="pm-account-menu-wrap" ref={accountMenuRef}>
          <button
            type="button"
            className="pm-account-trigger"
            onClick={() => setAccountMenuOpen((v) => !v)}
            aria-expanded={accountMenuOpen}
            aria-haspopup="menu"
            title={`${currentUser.name} (${currentUser.email}) — Abrir menu da conta`}
          >
            <UserAvatar
              name={currentUser.name}
              initials={currentUser.initials}
              avatarUrl={currentUser.avatar_url}
              size={24}
              fontSize={10}
            />
            <span className="pm-account-name">{firstName}</span>
            <ChevronDown size={13} style={{ color: 'var(--muted)', flexShrink: 0 }} />
          </button>

          {accountMenuOpen && (
            <div className="pm-account-popover" role="menu">
              <div className="pm-account-popover-hd">
                <div style={{ fontWeight: 700, fontSize: 12.5, color: 'var(--text)' }}>
                  {currentUser.name}
                </div>
                <div
                  style={{
                    fontSize: 11,
                    color: 'var(--muted)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}
                >
                  {currentUser.email}
                </div>
                {hasSpace && (
                  <span
                    style={{
                      display: 'inline-block',
                      marginTop: 5,
                      fontSize: 10,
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

              <button
                type="button"
                className="pm-account-menu-item"
                role="menuitem"
                onClick={() => {
                  setAccountMenuOpen(false);
                  toggleTheme();
                }}
              >
                {theme === 'dark' ? <Sun size={14} /> : <Moon size={14} />}
                <span>
                  {theme === 'dark' ? 'Modo Claro (Feedz)' : 'Modo Escuro (Navy)'}
                </span>
              </button>

              <a
                href={`${(import.meta.env.VITE_PORTAL_URL || 'https://permahub.com.br').replace(/\/+$/, '')}/dashboard`}
                className="pm-account-menu-item"
                role="menuitem"
                style={{ textDecoration: 'none' }}
                onClick={() => setAccountMenuOpen(false)}
              >
                <ArrowLeft size={14} />
                <span>Voltar ao Portal</span>
              </a>

              {import.meta.env.VITE_SSO_ONLY !== 'true' && (
                <button
                  type="button"
                  className="pm-account-menu-item"
                  role="menuitem"
                  onClick={() => {
                    setAccountMenuOpen(false);
                    setLoginModalOpen(true);
                  }}
                >
                  <RefreshCw size={14} />
                  <span>Trocar Conta Google</span>
                </button>
              )}

              <div className="pm-account-menu-sep" />

              <button
                type="button"
                className="pm-account-menu-item danger"
                role="menuitem"
                onClick={() => {
                  setAccountMenuOpen(false);
                  logout();
                }}
              >
                <LogOut size={14} />
                <span>Sair</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
};
