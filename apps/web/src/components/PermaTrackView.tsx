import React, { useEffect, useMemo, useState } from 'react';
import {
  Calendar,
  CheckCircle2,
  Clock,
  ExternalLink,
  History,
  PenSquare,
  Plus,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import type { PermaTrackWorklog } from '../types/contract';
import {
  canManageMembersRole,
  formatHours,
  getTodayBrtYmd,
  resolveEffectiveSpaceRole,
} from '../utils/format';

interface AllocationRow {
  localId: string;
  worklogId?: string;
  itemId: string;
  projectLabel: string;
  percentage: number;
  activity: string;
  description: string;
  approvalStatus: PermaTrackWorklog['approval_status'];
  slaStatus: string;
}

const DAILY_BASE_HOURS = 8.0;

const ACTIVITY_OPTIONS = [
  'Desenvolvimento',
  'Reunião / Alinhamento',
  'Revisão de PR / QA',
  'Governança & Dados',
  'Correção / Suporte',
  'Planejamento',
];

function formatWeekdayPtBr(ymd: string): string {
  if (!ymd) return '';
  const d = new Date(`${ymd.slice(0, 10)}T12:00:00`);
  if (Number.isNaN(d.getTime())) return ymd;
  return d.toLocaleDateString('pt-BR', {
    weekday: 'long',
    day: '2-digit',
    month: 'long',
  });
}

function formatTableDatePtBr(ymd: string): string {
  if (!ymd) return '';
  const d = new Date(`${ymd.slice(0, 10)}T12:00:00`);
  if (Number.isNaN(d.getTime())) return ymd;
  const datePart = d.toLocaleDateString('pt-BR');
  const wk = d.toLocaleDateString('pt-BR', { weekday: 'long' }).split('-')[0];
  return `${datePart} (${wk})`;
}

function inferActivityFromWorklog(wl: PermaTrackWorklog): string {
  const txt = `${wl.item_title} ${wl.ai_justification}`.toLowerCase();
  if (txt.includes('reuni') || txt.includes('alinhamento')) return 'Reunião / Alinhamento';
  if (txt.includes('pr') || txt.includes('valida') || txt.includes('qa')) return 'Revisão de PR / QA';
  if (txt.includes('govern') || txt.includes('schema') || txt.includes('sla')) return 'Governança & Dados';
  if (txt.includes('bug') || txt.includes('erro') || txt.includes('corre')) return 'Correção / Suporte';
  return 'Desenvolvimento';
}

export const PermaTrackView: React.FC = () => {
  const worklogs = useAppStore((s) => s.worklogs);
  const flatItems = useAppStore((s) => s.flatItems);
  const currentUser = useAppStore((s) => s.currentUser);
  const spaces = useAppStore((s) => s.spaces);
  const activeSpaceKey = useAppStore((s) => s.activeSpaceKey);
  const schema = useAppStore((s) => s.schema);
  const usersDirectory = useAppStore((s) => s.usersDirectory);
  const generateAiWorklogs = useAppStore((s) => s.generateAiWorklogs);
  const confirmOrApproveWorklog = useAppStore((s) => s.confirmOrApproveWorklog);
  const openTicketDrawer = useAppStore((s) => s.openTicketDrawer);
  const pushToast = useAppStore((s) => s.pushToast);

  const [subTab, setSubTab] = useState<'launch' | 'history'>('launch');
  const [launchType, setLaunchType] = useState<'allocation' | 'absence'>('allocation');
  const [targetUserId, setTargetUserId] = useState<string>(currentUser.id);
  const [targetDate, setTargetDate] = useState<string>(() => getTodayBrtYmd());
  const [generating, setGenerating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [absenceNote, setAbsenceNote] = useState('Day off / Férias programadas');

  const [allocations, setAllocations] = useState<AllocationRow[]>([]);

  const [granularity, setGranularity] = useState<'day' | 'week' | 'month'>('day');
  const [historyStart, setHistoryStart] = useState<string>(() => {
    const d = new Date();
    d.setDate(d.getDate() - 14);
    return d.toISOString().slice(0, 10);
  });
  const [historyEnd, setHistoryEnd] = useState<string>(() =>
    new Date().toISOString().slice(0, 10)
  );
  const [historyUserFilter, setHistoryUserFilter] = useState<string>(currentUser.id);

  useEffect(() => {
    setTargetUserId(currentUser.id);
    setHistoryUserFilter(currentUser.id);
  }, [currentUser.id]);

  useEffect(() => {
    const dayLogs = worklogs.filter(
      (w) =>
        w.assignee_id === targetUserId &&
        (!w.work_date || w.work_date.slice(0, 10) === targetDate)
    );
    const sourceLogs =
      dayLogs.length > 0
        ? dayLogs
        : worklogs.filter((w) => w.assignee_id === targetUserId).slice(0, 3);

    if (sourceLogs.length === 0) {
      setAllocations([
        {
          localId: 'row-init-1',
          itemId: flatItems[0]?.id || '',
          projectLabel: flatItems[0]
            ? `${flatItems[0].code} — ${flatItems[0].title}`
            : 'PERMANEO - Outras atividades',
          percentage: 100,
          activity: 'Desenvolvimento',
          description: '',
          approvalStatus: 'draft',
          slaStatus: 'on_track',
        },
      ]);
      return;
    }

    const totalH = sourceLogs.reduce((s, w) => s + Number(w.allocated_hours || 0), 0);
    const mapped: AllocationRow[] = sourceLogs.map((wl, idx) => {
      const pct =
        totalH > 0
          ? Number(
              (
                (Number(wl.allocated_hours || 0) /
                  Math.max(totalH, DAILY_BASE_HOURS)) *
                100
              ).toFixed(1)
            )
          : idx === 0
            ? 100
            : 0;
      return {
        localId: wl.id,
        worklogId: wl.id,
        itemId: wl.item_id,
        projectLabel: `${wl.item_code} — ${wl.item_title}`,
        percentage: pct,
        activity: inferActivityFromWorklog(wl),
        description: wl.final_justification || wl.ai_justification,
        approvalStatus: wl.approval_status,
        slaStatus: wl.sla_status,
      };
    });

    const sumPct = mapped.reduce((s, r) => s + r.percentage, 0);
    if (sumPct > 0 && Math.abs(sumPct - 100) > 0.1 && mapped.length > 0) {
      const factor = 100 / sumPct;
      let acc = 0;
      mapped.forEach((r, i) => {
        if (i === mapped.length - 1) {
          r.percentage = Number(Math.max(0, 100 - acc).toFixed(1));
        } else {
          r.percentage = Number((r.percentage * factor).toFixed(1));
          acc += r.percentage;
        }
      });
    }

    setAllocations(mapped);
  }, [worklogs, targetUserId, targetDate, flatItems]);

  const totalPct = useMemo(
    () =>
      Number(
        allocations.reduce((s, a) => s + Number(a.percentage || 0), 0).toFixed(1)
      ),
    [allocations]
  );

  const isValid100 = launchType === 'absence' || Math.abs(totalPct - 100) <= 0.1;

  const handleAutoFillWithAI = async () => {
    setGenerating(true);
    await generateAiWorklogs(targetUserId, targetDate);
    setGenerating(false);
  };

  const handleAddProjectRow = () => {
    const firstItem = flatItems[0];
    setAllocations((prev) => [
      ...prev,
      {
        localId: `row-${Date.now()}`,
        itemId: firstItem?.id || '',
        projectLabel: firstItem
          ? `${firstItem.code} — ${firstItem.title}`
          : 'PERMANEO - Outras atividades',
        percentage: Math.max(0, Number((100 - totalPct).toFixed(1))),
        activity: 'Desenvolvimento',
        description: '',
        approvalStatus: 'draft',
        slaStatus: 'on_track',
      },
    ]);
  };

  const handleRemoveRow = (localId: string) => {
    setAllocations((prev) => prev.filter((r) => r.localId !== localId));
  };

  const handleNormalizeTo100 = () => {
    if (allocations.length === 0) return;
    if (totalPct <= 0) {
      const eq = Number((100 / allocations.length).toFixed(1));
      setAllocations((prev) =>
        prev.map((r, i) => ({
          ...r,
          percentage:
            i === prev.length - 1
              ? Number((100 - eq * (prev.length - 1)).toFixed(1))
              : eq,
        }))
      );
      return;
    }
    let acc = 0;
    const factor = 100 / totalPct;
    setAllocations((prev) =>
      prev.map((r, i) => {
        if (i === prev.length - 1) {
          return { ...r, percentage: Number(Math.max(0, 100 - acc).toFixed(1)) };
        }
        const p = Number((r.percentage * factor).toFixed(1));
        acc += p;
        return { ...r, percentage: p };
      })
    );
  };

  const handleSaveAllocation = async (
    targetStatus: 'confirmed_by_user' | 'approved_by_manager'
  ) => {
    if (!isValid100) {
      pushToast('A soma dos percentuais precisa fechar exatamente 100%.', 'warning');
      return;
    }
    if (launchType === 'absence') {
      pushToast(`Ausência registrada para ${targetDate}: ${absenceNote}`, 'success');
      return;
    }

    setSaving(true);
    let savedCount = 0;
    for (const row of allocations) {
      if (row.worklogId) {
        const hoursVal = Number(((row.percentage / 100) * DAILY_BASE_HOURS).toFixed(2));
        const descWithAct = row.description.trim()
          ? `[${row.activity}] ${row.description.trim()}`
          : `[${row.activity}] ${row.projectLabel}`;
        await confirmOrApproveWorklog(
          row.worklogId,
          hoursVal,
          descWithAct,
          targetStatus
        );
        savedCount += 1;
      }
    }
    setSaving(false);
    if (savedCount === 0) {
      pushToast(
        'Alocação de 100% registrada. Use "Sugerir pelo PermaPlan" para sincronizar apontamentos automáticos.',
        'success'
      );
    }
  };

  const historyRows = useMemo(() => {
    const start = new Date(`${historyStart}T12:00:00`);
    const end = new Date(`${historyEnd}T12:00:00`);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return [];

    const userObj =
      usersDirectory.find((u) => u.id === historyUserFilter) || currentUser;
    const rows: {
      dateYmd: string;
      isWeekend: boolean;
      collaborator: string;
      entries: PermaTrackWorklog[];
    }[] = [];

    const cursor = new Date(start);
    let guard = 0;
    while (cursor <= end && guard < 45) {
      const ymd = cursor.toISOString().slice(0, 10);
      const day = cursor.getDay();
      const isWeekend = day === 0 || day === 6;
      const entries = worklogs.filter(
        (w) =>
          (!historyUserFilter || w.assignee_id === historyUserFilter) &&
          (w.work_date || '').slice(0, 10) === ymd
      );
      rows.push({
        dateYmd: ymd,
        isWeekend,
        collaborator: userObj.name,
        entries,
      });
      cursor.setDate(cursor.getDate() + 1);
      guard += 1;
    }
    return rows.reverse();
  }, [historyStart, historyEnd, historyUserFilter, worklogs, usersDirectory, currentUser]);

  const expectedDays = historyRows.filter((r) => !r.isWeekend).length;
  const allocatedDays = historyRows.filter(
    (r) => !r.isWeekend && r.entries.length > 0
  ).length;
  const reconciledPct =
    expectedDays > 0 ? Math.round((allocatedDays / expectedDays) * 1000) / 10 : 0;

  const selectedCollaborator =
    usersDirectory.find((u) => u.id === targetUserId) || currentUser;
  const effectiveRole = resolveEffectiveSpaceRole(
    currentUser,
    schema,
    spaces,
    activeSpaceKey
  );
  const canSelectOtherUsers = canManageMembersRole(effectiveRole);
  const canApproveAsManager =
    canSelectOtherUsers ||
    currentUser.role === 'admin' ||
    currentUser.role === 'manager';

  useEffect(() => {
    if (!canSelectOtherUsers) {
      if (targetUserId !== currentUser.id) setTargetUserId(currentUser.id);
      if (historyUserFilter !== currentUser.id) {
        setHistoryUserFilter(currentUser.id);
      }
    }
  }, [canSelectOtherUsers, currentUser.id, targetUserId, historyUserFilter]);

  return (
    <div className="pm-track-wrap">
      {/* Cabeçalho Acolhedor Estilo Feedz + Identidade Grupo Permaneo */}
      <div className="pm-track-hero">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700, color: 'var(--text)' }}>
              Olá, {selectedCollaborator.name.split(' ')[0]}
            </h2>
            <span
              style={{
                fontSize: 11.5,
                fontWeight: 600,
                padding: '3px 10px',
                borderRadius: 999,
                background: '#EEF0FA',
                color: '#3A4183',
              }}
            >
              {formatWeekdayPtBr(targetDate)}
            </span>
          </div>
          <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>
            Registre sua dedicação do dia com leveza ou preencha automaticamente pelas entregas do PermaPlan.
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <div className="pm-mode-switcher">
            <button
              type="button"
              className={`pm-mode-tab ${subTab === 'launch' ? 'active' : ''}`}
              onClick={() => setSubTab('launch')}
            >
              <PenSquare size={14} />
              <span>Lançamento</span>
            </button>
            <button
              type="button"
              className={`pm-mode-tab ${subTab === 'history' ? 'active' : ''}`}
              onClick={() => setSubTab('history')}
            >
              <History size={14} />
              <span>Histórico</span>
            </button>
          </div>

          {canSelectOtherUsers && (
            <select
              className="pm-select"
              style={{ width: 195, height: 36 }}
              value={targetUserId}
              onChange={(e) => setTargetUserId(e.target.value)}
              aria-label="Selecionar colaborador"
            >
              {usersDirectory.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            disabled={generating}
            className="pm-btn pm-btn-indigo"
            onClick={handleAutoFillWithAI}
          >
            <Sparkles size={14} />
            <span>
              {generating ? 'Buscando entregas...' : 'Sugerir pelo PermaPlan'}
            </span>
          </button>
        </div>
      </div>

      {/* ==================== SUB-ABA 1: LANÇAMENTO CLEAN FEEDZ ==================== */}
      {subTab === 'launch' ? (
        <div
          className="pm-card"
          style={{
            maxWidth: 920,
            width: '100%',
            margin: '0 auto',
            padding: '26px 30px',
          }}
        >
          {/* Linha Superior Limpa: Modalidade + Data lado a lado */}
          <div
            style={{
              display: 'flex',
              alignItems: 'flex-end',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 16,
              paddingBottom: 20,
              marginBottom: 20,
              borderBottom: '1px solid var(--border-subtle)',
            }}
          >
            <div>
              <div
                style={{
                  fontSize: 11.5,
                  fontWeight: 600,
                  color: 'var(--muted)',
                  marginBottom: 6,
                }}
              >
                Tipo de registro
              </div>
              <div className="pm-mode-switcher">
                <button
                  type="button"
                  className={`pm-mode-tab ${launchType === 'allocation' ? 'active' : ''}`}
                  onClick={() => setLaunchType('allocation')}
                >
                  Alocação em Projetos
                </button>
                <button
                  type="button"
                  className={`pm-mode-tab ${launchType === 'absence' ? 'active' : ''}`}
                  onClick={() => setLaunchType('absence')}
                >
                  Férias / Day off / Licenças
                </button>
              </div>
            </div>

            <div style={{ minWidth: 210 }}>
              <div
                style={{
                  fontSize: 11.5,
                  fontWeight: 600,
                  color: 'var(--muted)',
                  marginBottom: 6,
                }}
              >
                Data do lançamento
              </div>
              <input
                type="date"
                className="pm-input tabular-nums"
                style={{ height: 36 }}
                value={targetDate}
                onChange={(e) => setTargetDate(e.target.value)}
              />
            </div>
          </div>

          {launchType === 'absence' ? (
            <div
              style={{
                padding: '18px 20px',
                borderRadius: 12,
                border: '1px solid var(--border)',
                background: 'var(--surface-elevated)',
                marginBottom: 18,
              }}
            >
              <label
                style={{
                  display: 'block',
                  fontSize: 12,
                  fontWeight: 600,
                  color: 'var(--muted)',
                  marginBottom: 6,
                }}
              >
                Observação da ausência ou licença
              </label>
              <input
                className="pm-input"
                value={absenceNote}
                onChange={(e) => setAbsenceNote(e.target.value)}
              />
            </div>
          ) : (
            <>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginBottom: 12,
                }}
              >
                <div>
                  <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--text)' }}>
                    Atividades do Dia
                  </span>
                  <span style={{ fontSize: 12, color: 'var(--muted)', marginLeft: 8 }}>
                    ({allocations.length}{' '}
                    {allocations.length === 1 ? 'projeto vinculado' : 'projetos vinculados'})
                  </span>
                </div>
                <button
                  type="button"
                  className="pm-btn pm-btn-sm pm-btn-sage-ghost"
                  onClick={handleAddProjectRow}
                >
                  <Plus size={13} /> Adicionar Projeto
                </button>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                {allocations.map((row) => {
                  const eqHours = ((row.percentage / 100) * DAILY_BASE_HOURS).toFixed(1);
                  return (
                    <div key={row.localId} className="pm-track-alloc-card">
                      <div className="pm-track-alloc-grid">
                        <div style={{ minWidth: 0 }}>
                          <label
                            style={{
                              display: 'block',
                              fontSize: 11.5,
                              fontWeight: 600,
                              color: 'var(--muted)',
                              marginBottom: 5,
                            }}
                          >
                            Projeto / Ticket
                          </label>
                          <select
                            className="pm-select"
                            value={row.itemId}
                            onChange={(e) => {
                              const found = flatItems.find(
                                (x) => x.id === e.target.value
                              );
                              setAllocations((prev) =>
                                prev.map((r) =>
                                  r.localId === row.localId
                                    ? {
                                        ...r,
                                        itemId: e.target.value,
                                        projectLabel: found
                                          ? `${found.code} — ${found.title}`
                                          : r.projectLabel,
                                      }
                                    : r
                                )
                              );
                            }}
                          >
                            {!flatItems.some((x) => x.id === row.itemId) && (
                              <option value={row.itemId}>{row.projectLabel}</option>
                            )}
                            {flatItems.map((it) => (
                              <option key={it.id} value={it.id}>
                                {it.code} — {it.title} ({it.area})
                              </option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label
                            style={{
                              display: 'block',
                              fontSize: 11.5,
                              fontWeight: 600,
                              color: 'var(--muted)',
                              marginBottom: 5,
                            }}
                          >
                            Atividade
                          </label>
                          <select
                            className="pm-select"
                            value={row.activity}
                            onChange={(e) =>
                              setAllocations((prev) =>
                                prev.map((r) =>
                                  r.localId === row.localId
                                    ? { ...r, activity: e.target.value }
                                    : r
                                )
                              )
                            }
                          >
                            {ACTIVITY_OPTIONS.map((opt) => (
                              <option key={opt} value={opt}>
                                {opt}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label
                            style={{
                              display: 'flex',
                              justifyContent: 'space-between',
                              fontSize: 11.5,
                              fontWeight: 600,
                              color: 'var(--muted)',
                              marginBottom: 5,
                            }}
                          >
                            <span>Dedicação (%)</span>
                            <span className="tabular-nums">{eqHours}h</span>
                          </label>
                          <input
                            type="number"
                            min={0}
                            max={100}
                            step={5}
                            className="pm-input tabular-nums"
                            style={{ fontWeight: 700 }}
                            value={row.percentage}
                            onChange={(e) => {
                              const val = Math.max(
                                0,
                                Math.min(100, Number(e.target.value || 0))
                              );
                              setAllocations((prev) =>
                                prev.map((r) =>
                                  r.localId === row.localId
                                    ? { ...r, percentage: val }
                                    : r
                                )
                              );
                            }}
                          />
                        </div>

                        <div style={{ display: 'inline-flex', gap: 4 }}>
                          {row.itemId && (
                            <button
                              type="button"
                              className="pm-btn pm-btn-icon"
                              onClick={() => openTicketDrawer(row.itemId)}
                              title="Ver detalhes do ticket"
                              aria-label="Ver detalhes do ticket"
                            >
                              <ExternalLink size={14} />
                            </button>
                          )}
                          {allocations.length > 1 && (
                            <button
                              type="button"
                              className="pm-btn pm-btn-icon"
                              style={{ color: 'var(--muted)' }}
                              onClick={() => handleRemoveRow(row.localId)}
                              title="Remover linha"
                              aria-label="Remover linha"
                            >
                              <Trash2 size={14} />
                            </button>
                          )}
                        </div>
                      </div>

                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 10,
                          flexWrap: 'wrap',
                        }}
                      >
                        <input
                          className="pm-input"
                          style={{ flex: '1 1 200px', minWidth: 0, background: 'var(--bg-deep)' }}
                          placeholder="Resumo breve da entrega realizada neste projeto..."
                          value={row.description}
                          onChange={(e) =>
                            setAllocations((prev) =>
                              prev.map((r) =>
                                r.localId === row.localId
                                  ? { ...r, description: e.target.value }
                                  : r
                              )
                            )
                          }
                        />

                        <div style={{ display: 'inline-flex', gap: 4 }}>
                          {[25, 50, 75, 100].map((preset) => (
                            <button
                              key={preset}
                              type="button"
                              onClick={() =>
                                setAllocations((prev) =>
                                  prev.map((r) =>
                                    r.localId === row.localId
                                      ? { ...r, percentage: preset }
                                      : r
                                  )
                                )
                              }
                              style={{
                                border:
                                  Math.abs(row.percentage - preset) < 0.2
                                    ? '1px solid #6467C1'
                                    : '1px solid var(--border)',
                                background:
                                  Math.abs(row.percentage - preset) < 0.2
                                    ? '#EEF0FA'
                                    : 'var(--surface)',
                                color:
                                  Math.abs(row.percentage - preset) < 0.2
                                    ? '#051235'
                                    : 'var(--muted)',
                                borderRadius: 6,
                                padding: '4px 8px',
                                fontSize: 11,
                                fontWeight: 600,
                                cursor: 'pointer',
                                fontFamily: 'inherit',
                              }}
                            >
                              {preset}%
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Barra Amigável de Fechamento 100% */}
              <div
                style={{
                  marginTop: 18,
                  padding: '14px 18px',
                  borderRadius: 12,
                  border: '1px solid var(--border)',
                  background: 'var(--surface-elevated)',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    fontSize: 13,
                    fontWeight: 600,
                    marginBottom: 8,
                  }}
                >
                  <span style={{ color: 'var(--muted)' }}>Total distribuído no dia</span>
                  <span
                    className="tabular-nums"
                    style={{
                      color: isValid100 ? '#15803D' : '#3A4183',
                      fontWeight: 700,
                    }}
                  >
                    {totalPct.toFixed(1)}% · {formatHours((totalPct / 100) * DAILY_BASE_HOURS)}
                  </span>
                </div>

                <div className="pm-hbar-track" style={{ height: 8 }}>
                  <div
                    className="pm-hbar-fill"
                    style={{
                      width: `${Math.min(100, totalPct)}%`,
                      background: isValid100 ? '#22A06B' : '#6467C1',
                    }}
                  />
                </div>

                {!isValid100 && (
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      marginTop: 8,
                      fontSize: 12,
                      color: 'var(--muted)',
                    }}
                  >
                    <span>
                      Para concluir o lançamento, o total precisa somar <strong>100%</strong>.
                    </span>
                    <button
                      type="button"
                      className="pm-btn pm-btn-sm pm-btn-sage-ghost"
                      onClick={handleNormalizeTo100}
                    >
                      Distribuir em 100%
                    </button>
                  </div>
                )}
              </div>
            </>
          )}

          {/* Rodapé Limpo de Confirmação */}
          <div
            style={{
              display: 'flex',
              justifyContent: 'flex-end',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 10,
              marginTop: 20,
            }}
          >
            {canApproveAsManager && (
              <button
                type="button"
                disabled={!isValid100 || saving}
                className="pm-btn"
                onClick={() => handleSaveAllocation('approved_by_manager')}
              >
                <ShieldCheck size={14} />
                <span>Aprovar como Gestor</span>
              </button>
            )}
            <button
              type="button"
              disabled={!isValid100 || saving}
              className="pm-btn pm-btn-primary"
              style={{ padding: '0 20px' }}
              onClick={() => handleSaveAllocation('confirmed_by_user')}
            >
              <CheckCircle2 size={15} />
              <span>{saving ? 'Salvando...' : 'Salvar Alocação'}</span>
            </button>
          </div>
        </div>
      ) : (
        /* ==================== SUB-ABA 2: HISTÓRICO DE ALOCAÇÕES CLEAN ==================== */
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div
            className="pm-kpi-grid"
            style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))' }}
          >
            <div className="pm-card pm-kpi-card">
              <div>
                <div className="pm-kpi-label">Conciliação no Período</div>
                <div
                  className="pm-kpi-value"
                  style={{
                    color:
                      reconciledPct >= 80
                        ? '#15803D'
                        : reconciledPct > 0
                          ? '#051235'
                          : 'var(--muted)',
                  }}
                >
                  {reconciledPct.toFixed(1)}%
                </div>
                <div className="pm-kpi-sub">Dias úteis conciliados</div>
              </div>
              <div className="pm-kpi-icon-ring">
                <CheckCircle2 size={19} color="#6467C1" />
              </div>
            </div>

            <div className="pm-card pm-kpi-card">
              <div>
                <div className="pm-kpi-label">Dias com Alocação</div>
                <div className="pm-kpi-value">{allocatedDays}</div>
                <div className="pm-kpi-sub">Registros lançados</div>
              </div>
              <div className="pm-kpi-icon-ring">
                <Clock size={19} color="#6467C1" />
              </div>
            </div>

            <div className="pm-card pm-kpi-card">
              <div>
                <div className="pm-kpi-label">Dias Úteis Esperados</div>
                <div className="pm-kpi-value">{expectedDays}</div>
                <div className="pm-kpi-sub">No intervalo filtrado</div>
              </div>
              <div className="pm-kpi-icon-ring">
                <Calendar size={19} color="#6467C1" />
              </div>
            </div>
          </div>

          <div
            className="pm-card"
            style={{
              padding: '14px 18px',
              display: 'flex',
              alignItems: 'flex-end',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 12,
            }}
          >
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
              <div style={{ width: 135 }}>
                <label style={{ display: 'block', fontSize: 11, fontWeight: 600, color: 'var(--muted)', marginBottom: 4 }}>
                  Visão
                </label>
                <select
                  className="pm-select"
                  value={granularity}
                  onChange={(e) =>
                    setGranularity(e.target.value as 'day' | 'week' | 'month')
                  }
                >
                  <option value="day">Por Dia</option>
                  <option value="week">Por Semana</option>
                  <option value="month">Por Mês</option>
                </select>
              </div>

              <div style={{ width: 155 }}>
                <label style={{ display: 'block', fontSize: 11, fontWeight: 600, color: 'var(--muted)', marginBottom: 4 }}>
                  Início
                </label>
                <input
                  type="date"
                  className="pm-input tabular-nums"
                  value={historyStart}
                  onChange={(e) => setHistoryStart(e.target.value)}
                />
              </div>

              <div style={{ width: 155 }}>
                <label style={{ display: 'block', fontSize: 11, fontWeight: 600, color: 'var(--muted)', marginBottom: 4 }}>
                  Fim
                </label>
                <input
                  type="date"
                  className="pm-input tabular-nums"
                  value={historyEnd}
                  onChange={(e) => setHistoryEnd(e.target.value)}
                />
              </div>

              {canSelectOtherUsers && (
                <div style={{ width: 200 }}>
                  <label style={{ display: 'block', fontSize: 11, fontWeight: 600, color: 'var(--muted)', marginBottom: 4 }}>
                    Colaborador
                  </label>
                  <select
                    className="pm-select"
                    value={historyUserFilter}
                    onChange={(e) => setHistoryUserFilter(e.target.value)}
                  >
                    {usersDirectory.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="pm-btn pm-btn-sm"
                onClick={() => {
                  const today = new Date().toISOString().slice(0, 10);
                  setHistoryStart(today);
                  setHistoryEnd(today);
                }}
              >
                Hoje
              </button>
              <button
                type="button"
                className="pm-btn pm-btn-sm"
                onClick={() => {
                  const end = new Date();
                  const start = new Date();
                  start.setDate(end.getDate() - 7);
                  setHistoryStart(start.toISOString().slice(0, 10));
                  setHistoryEnd(end.toISOString().slice(0, 10));
                }}
              >
                7 dias
              </button>
              <button
                type="button"
                className="pm-btn pm-btn-sm"
                onClick={() => {
                  const now = new Date();
                  const start = new Date(now.getFullYear(), now.getMonth(), 1);
                  setHistoryStart(start.toISOString().slice(0, 10));
                  setHistoryEnd(now.toISOString().slice(0, 10));
                }}
              >
                Mês atual
              </button>
              <button
                type="button"
                className="pm-btn pm-btn-sm pm-btn-primary"
                onClick={() => pushToast('Período atualizado.', 'info')}
              >
                <Search size={12} /> Filtrar
              </button>
            </div>
          </div>

          <div className="pm-grid-table-shell">
            <div className="pm-table-scroll">
              <table className="pm-grid-table">
              <thead>
                <tr>
                  <th style={{ width: 185 }}>Data</th>
                  <th style={{ width: 175 }}>Colaborador</th>
                  <th>Projetos &amp; Atividades</th>
                  <th style={{ width: 145 }}>Situação</th>
                </tr>
              </thead>
              <tbody>
                {historyRows.map((hr) => {
                  const sumDayHours = hr.entries.reduce(
                    (s, e) => s + Number(e.allocated_hours || 0),
                    0
                  );
                  const allApproved =
                    hr.entries.length > 0 &&
                    hr.entries.every((e) => e.approval_status === 'approved_by_manager');
                  const allConfirmed =
                    hr.entries.length > 0 &&
                    hr.entries.every((e) => e.approval_status !== 'draft');

                  return (
                    <tr
                      key={hr.dateYmd}
                      style={{ cursor: hr.isWeekend ? 'default' : 'pointer' }}
                      onClick={() => {
                        if (!hr.isWeekend) {
                          setTargetDate(hr.dateYmd);
                          setTargetUserId(historyUserFilter);
                          setSubTab('launch');
                        }
                      }}
                    >
                      <td className="tabular-nums" style={{ fontWeight: 500 }}>
                        {formatTableDatePtBr(hr.dateYmd)}
                      </td>
                      <td>{hr.collaborator}</td>
                      <td style={{ whiteSpace: 'normal' }}>
                        {hr.isWeekend ? (
                          <span
                            style={{
                              fontSize: 11,
                              padding: '2px 9px',
                              borderRadius: 999,
                              background: 'var(--bg-deep)',
                              color: 'var(--muted)',
                            }}
                          >
                            Final de semana
                          </span>
                        ) : hr.entries.length === 0 ? (
                          <span style={{ color: 'var(--muted)', fontSize: 12 }}>
                            Sem lançamento — clique para registrar
                          </span>
                        ) : (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                            {hr.entries.map((e) => {
                              const pct =
                                sumDayHours > 0
                                  ? (
                                      (Number(e.allocated_hours || 0) / sumDayHours) *
                                      100
                                    ).toFixed(0)
                                  : '100';
                              return (
                                <div
                                  key={e.id}
                                  style={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: 8,
                                    flexWrap: 'wrap',
                                    fontSize: 12.5,
                                  }}
                                >
                                  <span
                                    className="tabular-nums"
                                    style={{
                                      fontSize: 11,
                                      fontWeight: 700,
                                      padding: '2px 7px',
                                      borderRadius: 6,
                                      background: '#EEF0FA',
                                      color: '#3A4183',
                                    }}
                                  >
                                    {e.item_code} · {pct}%
                                  </span>
                                  <span style={{ fontWeight: 600 }}>{e.item_title}</span>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </td>
                      <td>
                        {hr.isWeekend ? (
                          <span style={{ color: 'var(--muted)', fontSize: 12 }}>—</span>
                        ) : hr.entries.length === 0 ? (
                          <span
                            style={{
                              fontSize: 11,
                              fontWeight: 700,
                              padding: '2px 9px',
                              borderRadius: 999,
                              background: '#FEF9C3',
                              color: '#854D0E',
                            }}
                          >
                            Pendente
                          </span>
                        ) : allApproved ? (
                          <span
                            style={{
                              fontSize: 11,
                              fontWeight: 700,
                              padding: '2px 9px',
                              borderRadius: 999,
                              background: '#DCFCE7',
                              color: '#15803D',
                            }}
                          >
                            Aprovado
                          </span>
                        ) : allConfirmed ? (
                          <span
                            style={{
                              fontSize: 11,
                              fontWeight: 700,
                              padding: '2px 9px',
                              borderRadius: 999,
                              background: '#EFF6FF',
                              color: '#1D4ED8',
                            }}
                          >
                            Confirmado
                          </span>
                        ) : (
                          <span
                            style={{
                              fontSize: 11,
                              fontWeight: 700,
                              padding: '2px 9px',
                              borderRadius: 999,
                              background: '#EEF0FA',
                              color: '#3A4183',
                            }}
                          >
                            Sugestão IA
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
