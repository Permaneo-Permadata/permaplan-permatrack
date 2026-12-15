import React, { useEffect, useId, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Coins,
  Lock,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';

export const FinOpsModal: React.FC = () => {
  const isOpen = useAppStore((s) => s.isFinOpsModalOpen);
  const setOpen = useAppStore((s) => s.setFinOpsModalOpen);
  const finopsStatus = useAppStore((s) => s.finopsStatus);
  const loadFinOpsStatus = useAppStore((s) => s.loadFinOpsStatus);
  const updateFinOpsCap = useAppStore((s) => s.updateFinOpsCap);
  const currentUser = useAppStore((s) => s.currentUser);

  const dlgRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const capInputId = useId();

  const [capInput, setCapInput] = useState('5.00');
  const [saving, setSaving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const emailLower = (currentUser.email || '').toLowerCase();
  const isMainAdmin =
    Boolean(currentUser.is_main_admin) ||
    emailLower === 'vinicius.pinheiro@grupopermaneo.com.br' ||
    emailLower === 'guilherme.pandur@grupopermaneo.com.br';

  useEffect(() => {
    const dlg = dlgRef.current;
    if (!dlg) return;
    if (isOpen) {
      void loadFinOpsStatus();
      if (!dlg.open) dlg.showModal();
    } else if (dlg.open) {
      dlg.close();
    }
  }, [isOpen, loadFinOpsStatus]);

  useEffect(() => {
    if (finopsStatus && typeof finopsStatus.max_cost_usd_24h === 'number') {
      setCapInput(finopsStatus.max_cost_usd_24h.toFixed(2));
    }
  }, [finopsStatus]);

  // Fallback light-dismiss for browsers without native <dialog closedby="any">
  useEffect(() => {
    const dlg = dlgRef.current;
    if (!dlg || 'closedBy' in HTMLDialogElement.prototype) return;

    const isOutside = (e: PointerEvent) => {
      const r = dlg.getBoundingClientRect();
      return (
        e.clientX < r.left ||
        e.clientX > r.right ||
        e.clientY < r.top ||
        e.clientY > r.bottom
      );
    };

    let pressedOutside = false;
    const onPointerDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onPointerUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e)) {
        dlg.close();
      }
      pressedOutside = false;
    };

    dlg.addEventListener('pointerdown', onPointerDown);
    dlg.addEventListener('pointerup', onPointerUp);
    return () => {
      dlg.removeEventListener('pointerdown', onPointerDown);
      dlg.removeEventListener('pointerup', onPointerUp);
    };
  }, []);

  const spend = Number(finopsStatus?.spend_24h_usd ?? 0);
  const cap = Number(finopsStatus?.max_cost_usd_24h ?? 5.0);
  const remaining =
    typeof finopsStatus?.remaining_usd === 'number'
      ? finopsStatus.remaining_usd
      : Math.max(0, cap - spend);
  const calls = Number(finopsStatus?.calls_24h ?? 0);
  const exceeded = Boolean(finopsStatus?.budget_exceeded);
  const pct = cap > 0 ? Math.min(100, (spend / cap) * 100) : 0;

  const barColor = exceeded || pct >= 100
    ? '#DC4C4C'
    : pct >= 75
      ? '#D99B26'
      : '#22A06B';

  const oidcEnabled = finopsStatus?.oidc_jwks_enabled !== false;
  const originGuardEnabled = finopsStatus?.origin_guard_enabled !== false;

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await loadFinOpsStatus();
    } finally {
      setRefreshing(false);
    }
  };

  const handleSaveCap = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isMainAdmin || saving) return;
    const parsed = Number(capInput);
    setSaving(true);
    try {
      await updateFinOpsCap(parsed);
    } finally {
      setSaving(false);
    }
  };

  return (
    <dialog
      ref={dlgRef}
      className="pm-dialog narrow"
      aria-labelledby={titleId}
      {...({ closedby: 'any' } as Record<string, string>)}
      onClose={() => {
        if (dlgRef.current) dlgRef.current.returnValue = '';
        setOpen(false);
      }}
    >
      <div className="pm-dialog-hd">
        <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
          <Coins size={17} color="#A5A8E8" />
          <h1
            id={titleId}
            style={{
              margin: 0,
              fontSize: 15,
              fontWeight: 800,
              color: '#FFFFFF',
            }}
          >
            FinOps IA 24h &amp; Hardening · PermaPlan
          </h1>
        </div>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <button
            type="button"
            className="pm-btn pm-btn-icon"
            style={{
              width: 28,
              height: 28,
              background: 'rgba(255,255,255,0.1)',
              borderColor: 'rgba(255,255,255,0.18)',
              color: '#FFFFFF',
            }}
            onClick={handleRefresh}
            disabled={refreshing}
            title="Atualizar métricas FinOps 24h"
            aria-label="Atualizar métricas FinOps 24h"
          >
            <RefreshCw size={13} />
          </button>
          <button
            type="button"
            className="pm-btn pm-btn-icon"
            style={{
              width: 28,
              height: 28,
              background: 'rgba(255,255,255,0.1)',
              borderColor: 'rgba(255,255,255,0.18)',
              color: '#FFFFFF',
            }}
            onClick={() => setOpen(false)}
            aria-label="Fechar modal FinOps"
          >
            <X size={15} />
          </button>
        </div>
      </div>

      <div className="pm-dialog-bd" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        {/* Badges de Hardening Ativo */}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 7 }}>
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              fontSize: 11,
              fontWeight: 700,
              padding: '4px 10px',
              borderRadius: 999,
              background: oidcEnabled ? '#EEF0FA' : '#FEF3C7',
              color: oidcEnabled ? '#3A4183' : '#92400E',
              border: `1px solid ${oidcEnabled ? '#D8DCF2' : '#FDE68A'}`,
            }}
          >
            <ShieldCheck size={12} />
            OIDC JWKS RS256
          </span>

          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              fontSize: 11,
              fontWeight: 700,
              padding: '4px 10px',
              borderRadius: 999,
              background: originGuardEnabled ? '#DCFCE7' : '#FEF3C7',
              color: originGuardEnabled ? '#15803D' : '#92400E',
              border: `1px solid ${originGuardEnabled ? '#BBF7D0' : '#FDE68A'}`,
            }}
          >
            <Lock size={12} />
            Guard Origin/CSRF
          </span>

          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              fontSize: 11,
              fontWeight: 700,
              padding: '4px 10px',
              borderRadius: 999,
              background: '#051235',
              color: '#E0E2FF',
              border: '1px solid #6467C1',
            }}
          >
            IAOPS · FINOPS GUARD
          </span>
        </div>

        {/* Status Budget Exceeded */}
        <div
          style={{
            padding: '10px 13px',
            borderRadius: 10,
            background: exceeded ? '#FEE2E2' : '#DCFCE7',
            border: `1px solid ${exceeded ? '#FECACA' : '#BBF7D0'}`,
            color: exceeded ? '#991B1B' : '#15803D',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            fontSize: 12.5,
            fontWeight: 700,
          }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
            {exceeded ? <AlertTriangle size={15} /> : <CheckCircle2 size={15} />}
            {exceeded
              ? 'Teto FinOps atingido — rotas IA em fallback determinístico N0'
              : 'Orçamento FinOps 24h saudável (budget_exceeded: false)'}
          </span>
          <span className="tabular-nums" style={{ fontSize: 11.5 }}>
            {pct.toFixed(1)}%
          </span>
        </div>

        {/* Barra de Consumo */}
        <div>
          <div
            style={{
              height: 9,
              borderRadius: 999,
              background: 'var(--surface-2)',
              border: '1px solid var(--border)',
              overflow: 'hidden',
            }}
          >
            <div
              style={{
                width: `${pct}%`,
                height: '100%',
                background: barColor,
                transition: 'width 200ms ease',
              }}
            />
          </div>
        </div>

        {/* Grid KPIs FinOps */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
            gap: 10,
          }}
        >
          <div
            className="pm-card"
            style={{ padding: '11px 13px', background: 'var(--surface-elevated)' }}
          >
            <div style={{ fontSize: 11, color: 'var(--muted)', fontWeight: 600 }}>
              Gasto nas últimas 24h
            </div>
            <div
              className="tabular-nums"
              style={{ fontSize: 18, fontWeight: 800, color: 'var(--text)', marginTop: 2 }}
            >
              US$ {spend.toFixed(4)}
            </div>
          </div>

          <div
            className="pm-card"
            style={{ padding: '11px 13px', background: 'var(--surface-elevated)' }}
          >
            <div style={{ fontSize: 11, color: 'var(--muted)', fontWeight: 600 }}>
              Saldo Restante (24h)
            </div>
            <div
              className="tabular-nums"
              style={{
                fontSize: 18,
                fontWeight: 800,
                color: exceeded ? '#B91C1C' : '#15803D',
                marginTop: 2,
              }}
            >
              US$ {remaining.toFixed(4)}
            </div>
          </div>

          <div
            className="pm-card"
            style={{ padding: '11px 13px', background: 'var(--surface-elevated)' }}
          >
            <div style={{ fontSize: 11, color: 'var(--muted)', fontWeight: 600 }}>
              Chamadas LLM (24h)
            </div>
            <div
              className="tabular-nums"
              style={{ fontSize: 18, fontWeight: 800, color: 'var(--text)', marginTop: 2 }}
            >
              {calls}
            </div>
          </div>

          <div
            className="pm-card"
            style={{ padding: '11px 13px', background: 'var(--surface-elevated)' }}
          >
            <div style={{ fontSize: 11, color: 'var(--muted)', fontWeight: 600 }}>
              Teto Configurado (24h)
            </div>
            <div
              className="tabular-nums"
              style={{ fontSize: 18, fontWeight: 800, color: '#3A4183', marginTop: 2 }}
            >
              US$ {cap.toFixed(2)}
            </div>
          </div>
        </div>

        {/* Ajuste Ao Vivo do Teto (Exclusivo Main Admin) */}
        <div
          className="pm-card"
          style={{
            padding: '13px 15px',
            background: '#F8FAFC',
            border: '1px solid var(--border)',
          }}
        >
          <div
            style={{
              fontSize: 12,
              fontWeight: 800,
              color: 'var(--text)',
              marginBottom: 6,
            }}
          >
            Ajustar Teto Diário FinOps (`max_cost_usd_24h`)
          </div>
          {isMainAdmin ? (
            <form
              onSubmit={handleSaveCap}
              style={{ display: 'flex', alignItems: 'flex-end', gap: 10, flexWrap: 'wrap' }}
            >
              <div style={{ flex: 1, minWidth: 160 }}>
                <label
                  htmlFor={capInputId}
                  style={{
                    display: 'block',
                    fontSize: 11,
                    fontWeight: 600,
                    color: 'var(--muted)',
                    marginBottom: 4,
                  }}
                >
                  Valor máximo em USD (0 = ilimitado)
                </label>
                <input
                  id={capInputId}
                  type="number"
                  min="0"
                  step="0.25"
                  required
                  className="pm-input tabular-nums"
                  value={capInput}
                  onChange={(e) => setCapInput(e.target.value)}
                />
              </div>
              <button
                type="submit"
                className="pm-btn pm-btn-primary"
                disabled={saving}
              >
                {saving ? 'Salvando...' : 'Atualizar Teto Ao Vivo'}
              </button>
            </form>
          ) : (
            <div style={{ fontSize: 12, color: 'var(--muted)' }}>
              Apenas Main Admins podem alterar o teto FinOps 24h. Quando atingido,
              o serviço de IA faz fallback automático para <code>n0-budget-cap</code>.
            </div>
          )}
        </div>

        {/* Últimas Chamadas do Ledger (se disponíveis) */}
        {finopsStatus?.recent_entries && finopsStatus.recent_entries.length > 0 && (
          <div>
            <div
              style={{
                fontSize: 11.5,
                fontWeight: 700,
                color: 'var(--muted)',
                textTransform: 'uppercase',
                letterSpacing: 0.5,
                marginBottom: 6,
              }}
            >
              Últimas chamadas registradas
            </div>
            <div style={{ overflowX: 'auto', border: '1px solid var(--border)', borderRadius: 8 }}>
              <table
                style={{
                  width: '100%',
                  borderCollapse: 'collapse',
                  fontSize: 11.5,
                }}
              >
                <thead>
                  <tr style={{ background: 'var(--surface-2)', textAlign: 'left' }}>
                    <th style={{ padding: '6px 8px' }}>Rota</th>
                    <th style={{ padding: '6px 8px' }}>Modelo</th>
                    <th style={{ padding: '6px 8px', textAlign: 'right' }}>Custo</th>
                  </tr>
                </thead>
                <tbody>
                  {finopsStatus.recent_entries.slice(-5).reverse().map((ent, idx) => (
                    <tr
                      key={`${ent.ts || idx}-${idx}`}
                      style={{ borderTop: '1px solid var(--border-subtle)' }}
                    >
                      <td style={{ padding: '6px 8px' }}>
                        <code>{ent.route || 'llm'}</code>
                      </td>
                      <td style={{ padding: '6px 8px', color: 'var(--muted)' }}>
                        {ent.model || '—'}
                      </td>
                      <td
                        className="tabular-nums"
                        style={{ padding: '6px 8px', textAlign: 'right', fontWeight: 700 }}
                      >
                        US$ {Number(ent.cost_usd ?? 0).toFixed(4)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </dialog>
  );
};
