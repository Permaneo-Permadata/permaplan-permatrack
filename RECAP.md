# RECAP — PermaPlan + PermaTrack (`SYS-PLAN-SYS-TRACK`)

## 1. Cabeçalho Executivo e Progresso Geral

- **Projeto:** `SYS-PLAN-SYS-TRACK` (`PermaPlan` + `PermaTrack`) — **Arquitetura V3 Dual-Plane**
- **Épicos / Espaços Jira Espelhados:** `PDTI` (Permadata - Plataforma de Dados V.2), `PLI` e `PTI`
- **Responsável:** Luiz Pinheiro · Orquestração Dual-Plane Permaneo (`Orchestrator Carbon/Neon` + Workers `Gemini 3.8 Flash` & `Gemini 4 Hydrogen` + `N0` Python/Go)
- **Objetivo Central:** Substituir o Jira + apontamento manual de horas por uma plataforma unificada *no-code* (Kanban, Grid, **Gantt CPM**, **Planejador IA WBS**, **Predição SLA**, Resumo + SLA), com cálculo determinístico `N0` de horas úteis, tempo real via `SSE` e justificativas factuais auditadas por IA.
- **Progresso Geral:** `[██████████] 100%` *(Em produção no GCP Cloud Run `us-east1` — revisão `v4.1` Notebook-First + F1–F6 + 159 usuários Workspace + PostgreSQL 16 `permaplan-pg-us`)*
- **Artefatos Locais:**
  - Mapa Interativo (100% Offline): [mapa.html](file:///c:/Users/luiz.pinheiro/Desktop/MAIN-V3/PROJETOS/SYS-PLAN-SYS-TRACK/mapa.html)
  - Contrato Único: [docs/CONTRACT.md](file:///c:/Users/luiz.pinheiro/Desktop/MAIN-V3/PROJETOS/SYS-PLAN-SYS-TRACK/docs/CONTRACT.md)
  - Guia Deploy VM vs Cloud Run: [deploy/cloudrun/README_DEPLOY.md](file:///c:/Users/luiz.pinheiro/Desktop/MAIN-V3/PROJETOS/SYS-PLAN-SYS-TRACK/deploy/cloudrun/README_DEPLOY.md)
  - Suíte E2E Full-Stack Cross-Platform: [tests/e2e_full_stack.mjs](file:///c:/Users/luiz.pinheiro/Desktop/MAIN-V3/PROJETOS/SYS-PLAN-SYS-TRACK/tests/e2e_full_stack.mjs)
  - DataOps `N0`: [scripts/migrate_jira.py](file:///c:/Users/luiz.pinheiro/Desktop/MAIN-V3/PROJETOS/SYS-PLAN-SYS-TRACK/scripts/migrate_jira.py) · [scripts/export_bigquery_lineage.py](file:///c:/Users/luiz.pinheiro/Desktop/MAIN-V3/PROJETOS/SYS-PLAN-SYS-TRACK/scripts/export_bigquery_lineage.py)
  - Governança: [README.md](file:///c:/Users/luiz.pinheiro/Desktop/MAIN-V3/PROJETOS/SYS-PLAN-SYS-TRACK/README.md) · [DevOps.md](file:///c:/Users/luiz.pinheiro/Desktop/MAIN-V3/PROJETOS/SYS-PLAN-SYS-TRACK/DevOps.md) · [DataOps.md](file:///c:/Users/luiz.pinheiro/Desktop/MAIN-V3/PROJETOS/SYS-PLAN-SYS-TRACK/DataOps.md) · [IAOps.md](file:///c:/Users/luiz.pinheiro/Desktop/MAIN-V3/PROJETOS/SYS-PLAN-SYS-TRACK/IAOps.md) · [MLOps.md](file:///c:/Users/luiz.pinheiro/Desktop/MAIN-V3/PROJETOS/SYS-PLAN-SYS-TRACK/MLOps.md)

---

## 2. Tópicos do Projeto (Espelho Enxuto do Jira)

| ID | Tópico / Atividade | Card Jira | Progresso | Status | Entregável Técnico & Resultado Verificado |
|---|---|---|---|---|---|
| `T1` | Arquitetura, Benchmark `A1 vs A2` & Contrato Único | `PDTI-BASE` | `[██████████] 100%` | ✅ Concluído | [docs/CONTRACT.md](file:///c:/Users/luiz.pinheiro/Desktop/MAIN-V3/PROJETOS/SYS-PLAN-SYS-TRACK/docs/CONTRACT.md) travado com rotas `/api/*`, IAM Google, RBAC e tokens `DASHBOARDS`. |
| `T2` | Core Backend Go 1.26 + Motor `N0` SLA/Horas + Hub `SSE` | `PDTI-CORE` | `[██████████] 100%` | ✅ Concluído | `apps/api-go` com RBAC `403`, roll-up recursivo de horas, trava `422` em `BLOCKED` e stream `SSE`. |
| `T3` | Persistência Dual + Jira Incremental + BigQuery Lineage | `PDTI-DATA` | `[██████████] 100%` | ✅ Concluído | `001_init_postgres.sql` + SQLite WAL + [scripts/migrate_jira.py](file:///c:/Users/luiz.pinheiro/Desktop/MAIN-V3/PROJETOS/SYS-PLAN-SYS-TRACK/scripts/migrate_jira.py) (`--since-days`, 17 usuários) + [scripts/export_bigquery_lineage.py](file:///c:/Users/luiz.pinheiro/Desktop/MAIN-V3/PROJETOS/SYS-PLAN-SYS-TRACK/scripts/export_bigquery_lineage.py). |
| `T4` | Frontend React 19 + Gantt CPM + Planejador IA WBS + Predição SLA | `PDTI-WEB` | `[██████████] 100%` | ✅ Concluído | `apps/web` com Design System `DASHBOARDS`, Dual Theme, DnD, Grid, Gantt CPM, Planejador IA WBS, Predição SLA, `PermaTrack` e layout Notebook-First (`v4.1`). |
| `T5` | IA Dual-Plane (`Gemini 3.8 Flash` + `Gemini 4 Hydrogen`) + `iaops_comum` | `PDTI-IA` | `[██████████] 100%` | ✅ Concluído | `services/ia-permatrack` com roteamento Dual-Plane (`Orchestrator Carbon/Neon`), guarda `Faithfulness N0`, máscara PII e telemetria `interacoes.jsonl`. |
| `T6` | Hardening P0 Docker/Nginx + CI/CD + E2E Cross-Platform | `PDTI-OPS` | `[██████████] 100%` | ✅ Concluído | `docker-compose.yml` (`AUTH_MODE=production`, sem portas públicas `8090`/`8080`), Nginx não-root + headers P0, `uv` pinado, job `e2e-full-stack` no CI (`5/5` verde). |
| `T7` | Aprovação Gate 2, Deploy Produtivo & Cutover `us-east1` | `PDTI-REL` | `[██████████] 100%` | ✅ Concluído | Stack migrada e ativa em **`us-east1`** (`permaplan-web-00004-vdk` `:v4.1`, `permaplan-api-00003-g9m`, `permaplan-ia-00002-9zn`, `permaplan-pg-us`); `southamerica-east1` mantida temporariamente como contingência. |

---

## 3. Log Cronológico Desde a Abertura (Append-Only)

- **`2026-12-08` — Benchmark Empírico `A1 vs A2` & Decisão de Arquitetura (`ADR_001`):**
  - Core `Go 1.26` venceu por **`89,4x`** no cálculo determinístico `N0` de SLA/horas úteis e atingiu **`100%` de entrega estável** em 184 conexões `SSE` simultâneas (`< 5ms`).
- **`2026-12-08` — IAM Google + Multi-Espaço + No-Code (`V2`):**
  - Isolamento estrito por espaço, Main Admins imutáveis (`usr_vp`, `usr_gp`), Áreas e Grupos Multidisciplinares, 7 Status e 3 Prioridades padrão editáveis/excluíveis.
- **`2026-12-15` — Hardening P0, E2E Cross-Platform, DataOps Warehouse & Arquitetura V3 Dual-Plane (`Gaps G13–G18`):**
  - **Hardening P0 (`G13`):** `docker-compose.yml` alterado para `AUTH_MODE=production` e `AUTH_ALLOW_HEADER_SWITCH=false` por padrão; `8090` fechado externamente e `8080` restrito a `127.0.0.1`; `healthcheck` em `permaplan-ia` e `condition: service_healthy` em `permaplan-api`; `uv` pinado (`0.6.14`) com `.[bigquery]`; Nginx não-root (`:8080`) com `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy` e `proxy_buffering off` para SSE; criado `deploy/cloudrun/README_DEPLOY.md`.
  - **E2E Cross-Platform & CI (`G14`):** `tests/e2e_full_stack.mjs` adaptado para Linux/macOS/Windows (`IA_PYTHON_BIN`, `PERMAPLAN_API_BIN`); adicionado job `e2e-full-stack` no `.github/workflows/ci.yml` em `ubuntu-latest`.
  - **DataOps Incremental & BigQuery (`G15`, `G16`):** `scripts/migrate_jira.py` atualizado com os 17 colaboradores oficiais e flag `--since-days`; criado `scripts/export_bigquery_lineage.py` (`N0`) para exportação NDJSON/BigQuery de `work_items`, `issue_activity_ledger` e `permatrack_worklogs`.
  - **Documentação & Mapa V3 (`G18`):** Atualizados `RECAP.md`, `DevOps.md`, `DataOps.md`, `IAOps.md`, `MLOps.md`, `README.md` e `mapa.html` (100% offline).
- **`2026-12-15` — PermaPlan Mobile Executivo V1 (`Nível 1 + 2`: Web Mobile-First + PWA + `ADR_002`):**
  - **Camada PWA (`T1`):** Gerados ícones PNG oficiais (`192`, `512`, `180` px via `scripts/generate_pwa_icons.py`), criados `manifest.webmanifest`, `sw.js` (`NetworkOnly` estrito para `/api/*`), `offline.html`, `src/utils/pwa.ts` e `PwaInstallBanner.tsx` (Android 1-toque + iOS Safari).
  - **Shell Mobile-First & SSE (`T2`):** Criados `MobileBottomNav.tsx` (4 abas de polegar + badge `BLOCKED`) e `src/styles/mobile.css` (`100dvh`, safe areas, off-canvas `Sidebar`, `Topbar` responsiva, drawers full-screen em `<= 768px`, zero regressão Desktop) + reconexão silenciosa de `SSE` em `visibilitychange`/`online` + rota `/m`.
  - **Visões Touch (`T3`):** `KanbanView` com pílulas de coluna e `<select>` de status touch (preservando trava `422` em `BLOCKED`), 3 chips executivos de 1 toque no `CopilotDrawer` e ergonomia mobile em `TicketDrawer`, `OverviewView`, `PermaTrackView`, `GridView` e `ProjectGanttView`.
  - **Infra & Ponte App Profissional (`T4`):** `deploy/nginx.conf` atualizado com headers de cache PWA (`no-cache` em `/sw.js`) e publicada `docs/ADR_002_MOBILE_STRATEGY.md` preparando o terreno para o futuro App Profissional (`Nível 4/5`). Homologação `tsc`, `vite build` e E2E (`10/10`) aprovadas.
- **`2026-12-15` — Promoção Harnaissance `F1–F6`, Migração `us-east1` (`v4`) & Ergonomia Notebook-First (`v4.1`):**
  - **Harnaissance `F1–F6` (`dce9321` / `ccb84d5`):** Promovidos Copiloto Unificado com `ACTIONS:` + Planejar Épico (`F1`), Planner IA de Card + DoD (`F2`), Combined Board Multi-Espaço & Grupos (`F3`), Preditor de Conflitos/Sobrecarga `N0` (`F4`), Webhook PR/Agent Run (`F5`), e Hardening JWKS + Anti-CSRF `withOriginGuard` + FinOps 24h (`F6`).
  - **Migração Completa para `us-east1` (`8ca0c7b` / `0205209` / `29dd253`):** Provisionados Artifact Registry `us-east1`, Cloud SQL `permaplan-pg-us` (PostgreSQL 16 com dump importado de `permaplan-pg`), Secret `permaplan-db-url-us`, e publicados `permaplan-ia` (`https://permaplan-ia-l3zofmrjxa-ue.a.run.app`), `permaplan-api` (`https://permaplan-api-l3zofmrjxa-ue.a.run.app`) e `permaplan-web` (`https://permaplan-web-l3zofmrjxa-ue.a.run.app`).
  - **Readequação Notebook-First (`c37b8c2` -> `:v4.1`):** Topbar single-row (`50px`) com menu de conta, Sidebar recolhível (`224px <-> 64px`), fim das abas duplicadas em desktop, toolbar compacta (`Top 5 avatares + +N`) e Kanban Full-Height Opção A (`permaplan-web-00004-vdk`), CI **5/5 verde** no GitHub Actions (`49650229211`).

---

## 4. Insights de Gargalos e Riscos Ativos

1. **Buffering de `SSE` em proxies reversos:** Mantidas as diretivas `proxy_buffering off; proxy_cache off; proxy_read_timeout 86400s;` em `deploy/nginx.conf` e documentado `--timeout 3600` para Cloud Run.
2. **Indisponibilidade ou ausência de `GEMINI_API_KEY`:** `apps/api-go` e `services/ia-permatrack` mantêm fallback determinístico `N0` local com disponibilidade de `100%`.
3. **Autenticação em Produção (`AUTH_MODE=production`):** Defaults seguros travados no `docker-compose.yml`; preencher `SESSION_SECRET`, `GOOGLE_OAUTH_CLIENT_ID` e `GOOGLE_OAUTH_CLIENT_SECRET` via cofre antes do boot produtivo.

---

## 5. Ponto de Retomada Literal (Próxima Ação)

- **Onde paramos:** Produção ativa em **`us-east1`** (`https://permaplan-web-l3zofmrjxa-ue.a.run.app`, commit `c37b8c2`, revisão `permaplan-web-00004-vdk` `:v4.1`) com login Google SSO autorizado e CI 5/5 verde.
- **Pendência opcional de custo:** Os recursos legados em `southamerica-east1` (`permaplan-web`, `permaplan-api`, `permaplan-ia` e Cloud SQL `permaplan-pg`) ainda estão ligados como contingência/fallback.
- **Próximo passo imediato:** Após validar o uso diário na versão `v4.1` em `us-east1`, decidir pelo desligamento/exclusão dos recursos antigos em `southamerica-east1` para eliminar custo duplicado (e encerrar os daemons locais `:5173/:8080/:8090` se não for mais testar localmente).
