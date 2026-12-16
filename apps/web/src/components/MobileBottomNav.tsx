import React, { useMemo } from 'react';
import { BarChart3, Clock, KanbanSquare, Sparkles } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';

export const MobileBottomNav: React.FC = () => {
  const activeView = useAppStore((s) => s.activeView);
  const setActiveView = useAppStore((s) => s.setActiveView);
  const isCopilotOpen = useAppStore((s) => s.isCopilotOpen);
  const setCopilotOpen = useAppStore((s) => s.setCopilotOpen);
  const flatItems = useAppStore((s) => s.flatItems);
  const overview = useAppStore((s) => s.overview);

  const blockedCount = useMemo(() => {
    if (flatItems.length > 0) {
      return flatItems.filter(
        (item) => String(item.status || '').toUpperCase() === 'BLOCKED'
      ).length;
    }
    return (
      overview.by_status.find(
        (slice) => String(slice.key || '').toUpperCase() === 'BLOCKED'
      )?.count ?? 0
    );
  }, [flatItems, overview.by_status]);

  const isResumoActive = !isCopilotOpen && activeView === 'overview';
  const isCardsActive = !isCopilotOpen && activeView === 'kanban';
  const isHorasActive = !isCopilotOpen && activeView === 'permatrack';

  return (
    <nav className="pm-mobile-bottom-nav" aria-label="Navegação Mobile">
      <button
        type="button"
        className={`pm-mobile-nav-btn ${isResumoActive ? 'active' : ''}`}
        onClick={() => {
          setCopilotOpen(false);
          setActiveView('overview');
        }}
        aria-current={isResumoActive ? 'page' : undefined}
      >
        <BarChart3 size={19} aria-hidden="true" />
        <span>Resumo</span>
      </button>

      <button
        type="button"
        className={`pm-mobile-nav-btn ${isCardsActive ? 'active' : ''}`}
        onClick={() => {
          setCopilotOpen(false);
          setActiveView('kanban');
        }}
        aria-current={isCardsActive ? 'page' : undefined}
      >
        <KanbanSquare size={19} aria-hidden="true" />
        <span>Cards</span>
        {blockedCount > 0 && (
          <span
            className="pm-mobile-nav-badge tabular-nums"
            title={`${blockedCount} item(ns) bloqueado(s)`}
            aria-label={`${blockedCount} itens bloqueados`}
          >
            {blockedCount > 99 ? '99+' : blockedCount}
          </span>
        )}
      </button>

      <button
        type="button"
        className={`pm-mobile-nav-btn ${isHorasActive ? 'active' : ''}`}
        onClick={() => {
          setCopilotOpen(false);
          setActiveView('permatrack');
        }}
        aria-current={isHorasActive ? 'page' : undefined}
      >
        <Clock size={19} aria-hidden="true" />
        <span>Horas</span>
      </button>

      <button
        type="button"
        className={`pm-mobile-nav-btn ${isCopilotOpen ? 'active' : ''}`}
        onClick={() => setCopilotOpen(!isCopilotOpen)}
        aria-pressed={isCopilotOpen}
      >
        <Sparkles size={19} aria-hidden="true" />
        <span>Copiloto</span>
      </button>
    </nav>
  );
};
