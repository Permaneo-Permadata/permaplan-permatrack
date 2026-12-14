import React, { useState } from 'react';
import { Send, Sparkles, X } from 'lucide-react';
import { api, ApiError } from '../api/client';
import { useAppStore } from '../store/useAppStore';
import { MarkdownView } from '../utils/markdown';

interface ChatTurn {
  id: string;
  role: 'user' | 'bot';
  content: string;
  citedCodes?: string[];
  meta?: string;
}

const QUICK_PROMPTS = [
  'Quais épicos ou tickets estão bloqueados ou com risco de SLA?',
  'Resuma a alocação de horas por pessoa e gargalos atuais.',
  'Quais entregas vencem nos próximos 7 dias?',
];

export const CopilotDrawer: React.FC = () => {
  const isCopilotOpen = useAppStore((s) => s.isCopilotOpen);
  const setCopilotOpen = useAppStore((s) => s.setCopilotOpen);
  const activeSpaceKey = useAppStore((s) => s.activeSpaceKey);
  const isOfflineFallback = useAppStore((s) => s.isOfflineFallback);
  const flatItems = useAppStore((s) => s.flatItems);
  const openTicketDrawer = useAppStore((s) => s.openTicketDrawer);

  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(false);
  const [turns, setTurns] = useState<ChatTurn[]>([
    {
      id: 'welcome',
      role: 'bot',
      content:
        'Olá! Sou o **Copiloto Permaneo** (`Faithfulness N0`). Posso analisar SLAs, impedimentos `BLOCKED`, carga de horas do `PermaTrack` e dependências do espaço ativo.',
      meta: 'IAOps Auditado · Zero Alucinação',
    },
  ]);

  if (!isCopilotOpen) return null;

  const sendPrompt = async (qText: string) => {
    const clean = qText.trim();
    if (!clean || loading) return;
    setQuestion('');
    const userTurn: ChatTurn = {
      id: `u_${Date.now()}`,
      role: 'user',
      content: clean,
    };
    setTurns((p) => [...p, userTurn]);
    setLoading(true);

    if (isOfflineFallback) {
      const blocked = flatItems.filter((x) => x.status === 'BLOCKED');
      const cited = blocked.map((x) => x.code);
      const reply: ChatTurn = {
        id: `b_${Date.now()}`,
        role: 'bot',
        content:
          blocked.length > 0
            ? `### Diagnóstico Local (${activeSpaceKey})\nEncontrei **${blocked.length}** ticket(s) em **BLOCKED** (relógio de SLA pausado):\n` +
              blocked
                .map(
                  (b) =>
                    `- **${b.code}** (${b.assignee_name}): ${b.blocked_reason || b.title}`
                )
                .join('\n')
            : `Todos os ${flatItems.length} tickets do espaço **${activeSpaceKey}** estão fluindo sem bloqueios ativos.`,
        citedCodes: cited,
        meta: 'local-n0-fallback · 8 ms',
      };
      setTurns((p) => [...p, reply]);
      setLoading(false);
      return;
    }

    try {
      const res = await api.askCopilot(activeSpaceKey, clean);
      setTurns((p) => [
        ...p,
        {
          id: `b_${Date.now()}`,
          role: 'bot',
          content: res.answer_markdown,
          citedCodes: res.cited_codes || [],
          meta: `${res.model || 'copiloto-permaneo'} · ${res.latency_ms ?? 0} ms`,
        },
      ]);
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? `HTTP ${err.status}: ${err.message}`
          : 'Não foi possível consultar o Copiloto IA agora.';
      setTurns((p) => [
        ...p,
        {
          id: `err_${Date.now()}`,
          role: 'bot',
          content: `> ⚠️ ${msg}`,
        },
      ]);
    } finally {
      setLoading(false);
    }
  };

  return (
    <section
      className="pm-copilot-panel"
      aria-label="Copiloto IA Grupo Permaneo"
    >
      <div
        style={{
          padding: '13px 16px',
          background: '#051235',
          color: '#FFFFFF',
          borderBottom: '1px solid rgba(255, 255, 255, 0.1)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
          <Sparkles size={17} color="#A5A8E8" />
          <div>
            <div style={{ fontWeight: 700, fontSize: 13.5 }}>
              Copiloto IA · PermaPlan &amp; PermaTrack
            </div>
            <div style={{ fontSize: 11, color: '#CBD5E8' }}>
              Contexto auditado de Tickets, SLAs e PermaTrack
            </div>
          </div>
        </div>

        <button
          type="button"
          className="pm-btn pm-btn-icon"
          style={{ width: 28, height: 28 }}
          onClick={() => setCopilotOpen(false)}
          aria-label="Fechar Copiloto"
        >
          <X size={15} />
        </button>
      </div>

      <div
        style={{
          flex: 1,
          overflowY: 'auto',
          padding: 14,
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
          background: 'var(--bg-deep)',
        }}
      >
        {turns.map((t) => (
          <div
            key={t.id}
            style={{
              flexShrink: 0,
              alignSelf: t.role === 'user' ? 'flex-end' : 'flex-start',
              maxWidth: '90%',
              padding: '9px 12px',
              borderRadius: 9,
              background:
                t.role === 'user' ? 'var(--primary-bg)' : 'var(--surface)',
              color: t.role === 'user' ? 'var(--primary-fg)' : 'var(--text)',
              border:
                t.role === 'bot' ? '1px solid var(--border)' : 'none',
              fontSize: 13,
            }}
          >
            {t.role === 'user' ? (
              <div style={{ fontWeight: 600 }}>{t.content}</div>
            ) : (
              <>
                <MarkdownView
                  content={t.content}
                  onClickTicketCode={(code) => openTicketDrawer(code)}
                />
                {t.citedCodes && t.citedCodes.length > 0 && (
                  <div
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      gap: 5,
                      marginTop: 8,
                    }}
                  >
                    {t.citedCodes.map((c) => (
                      <button
                        key={c}
                        type="button"
                        className="pm-cite-pill"
                        onClick={() => openTicketDrawer(c)}
                      >
                        🎫 {c}
                      </button>
                    ))}
                  </div>
                )}
                {t.meta && (
                  <div
                    style={{
                      fontSize: 10,
                      color: 'var(--muted)',
                      marginTop: 6,
                      textAlign: 'right',
                    }}
                  >
                    {t.meta}
                  </div>
                )}
              </>
            )}
          </div>
        ))}
        {loading && (
          <div style={{ fontSize: 12, color: 'var(--muted)', flexShrink: 0 }}>
            ✨ Analisando contexto factual dos tickets e SLAs...
          </div>
        )}
      </div>

      {/* Sugestões Rápidas */}
      <div
        style={{
          padding: '7px 10px',
          borderTop: '1px solid var(--border-subtle)',
          background: 'var(--surface)',
          display: 'flex',
          gap: 6,
          overflowX: 'auto',
        }}
      >
        {QUICK_PROMPTS.map((qp) => (
          <button
            key={qp}
            type="button"
            className="pm-btn pm-btn-sm"
            style={{ fontSize: 11 }}
            onClick={() => sendPrompt(qp)}
          >
            {qp.slice(0, 34)}…
          </button>
        ))}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          sendPrompt(question);
        }}
        style={{
          padding: 10,
          borderTop: '1px solid var(--border)',
          background: 'var(--surface-2)',
          display: 'flex',
          gap: 8,
        }}
      >
        <input
          className="pm-input"
          placeholder="Pergunte sobre épicos, SLAs ou horas..."
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
        />
        <button
          type="submit"
          disabled={loading}
          className="pm-btn pm-btn-primary pm-btn-icon"
          aria-label="Enviar pergunta"
        >
          <Send size={15} />
        </button>
      </form>
    </section>
  );
};
