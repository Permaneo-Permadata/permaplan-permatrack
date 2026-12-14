# RECAP — PermaPlan + PermaTrack (`SYS-PLAN-SYS-TRACK`)

## 1. Cabeçalho Executivo e Progresso Geral

- **Projeto:** `SYS-PLAN-SYS-TRACK` (`PermaPlan` + `PermaTrack`)
- **Épicos / Espaços Jira Espelhados:** `PDTI` (Permadata - Plataforma de Dados V.2), `PLI` e `PTI`
- **Responsável:** Luiz Pinheiro · Orquestração Multi-Squad Permaneo (`Backend Go`, `Frontend React/TS`, `IAOps Python`, `DevOps & ITSM Docs`)
- **Objetivo Central:** Substituir o Jira + apontamento manual de horas por uma plataforma unificada *no-code* (Kanban, Grid, Gantt, Resumo + SLA), com cálculo determinístico `N0` de horas úteis, tempo real via `SSE` e justificativas factuais auditadas por IA (`Gemini 2.5 Flash`).
- **Progresso Geral:** `[█████████░] 92%` *(T1–T6 100% concluídos e homologados em execução integrada E2E 7/7; aguardando aprovação do Gate 2 para deploy produtivo)*
- **Artefatos Locais:**
  - Mapa Interativo: [mapa.html](file:///c:/Users/luiz.pinheiro/Desktop/MAIN-V3/PROJETOS/SYS-PLAN-SYS-TRACK/mapa.html)
  - Contrato Único: [docs/CONTRACT.md](file:///c:/Users/luiz.pinheiro/Desktop/MAIN-V3/PROJETOS/SYS-PLAN-SYS-TRACK/docs/CONTRACT.md)
  - Suíte E2E Full-Stack & Launcher Local: [tests/e2e_full_stack.mjs](file:///c:/Users/luiz.pinheiro/Desktop/MAIN-V3/PROJETOS/SYS-PLAN-SYS-TRACK/tests/e2e_full_stack.mjs) · [start-local.ps1](file:///c:/Users/luiz.pinheiro/Desktop/MAIN-V3/PROJETOS/SYS-PLAN-SYS-TRACK/start-local.ps1)
  - Governança: [README.md](file:///c:/Users/luiz.pinheiro/Desktop/MAIN-V3/PROJETOS/SYS-PLAN-SYS-TRACK/README.md) · [DevOps.md](file:///c:/Users/luiz.pinheiro/Desktop/MAIN-V3/PROJETOS/SYS-PLAN-SYS-TRACK/DevOps.md) · [DataOps.md](file:///c:/Users/luiz.pinheiro/Desktop/MAIN-V3/PROJETOS/SYS-PLAN-SYS-TRACK/DataOps.md) · [IAOps.md](file:///c:/Users/luiz.pinheiro/Desktop/MAIN-V3/PROJETOS/SYS-PLAN-SYS-TRACK/IAOps.md) · [MLOps.md](file:///c:/Users/luiz.pinheiro/Desktop/MAIN-V3/PROJETOS/SYS-PLAN-SYS-TRACK/MLOps.md)
  - Domínio Corporativo: `DOMINIOS/PERMANEO/` · `DOMINIOS/PERMANEO/LACUNAS.md`

---

## 2. Tópicos do Projeto (Espelho Enxuto do Jira)

| ID | Tópico / Atividade | Card Jira | Progresso | Status | Entregável Técnico & Resultado Verificado |
|---|---|---|---|---|---|
| `T1` | Arquitetura, Benchmark `A1 vs A2` & Contrato Único | `PDTI-BASE` | `[██████████] 100%` | ✅ Concluído | [docs/CONTRACT.md](file:///c:/Users/luiz.pinheiro/Desktop/MAIN-V3/PROJETOS/SYS-PLAN-SYS-TRACK/docs/CONTRACT.md) travado com rotas `/api/*`, RBAC e tokens `DASHBOARDS`. |
| `T2` | Core Backend Go 1.26 + Motor `N0` SLA/Horas + Hub `SSE` | `PDTI-CORE` | `[██████████] 100%` | ✅ Concluído | `apps/api-go` (`11/11 go test PASS`, binário `15,6 MB`) com RBAC `403`, roll-up recursivo de horas, regra `422` em `BLOCKED` e stream `SSE`. |
| `T3` | Persistência Dual PostgreSQL 16 + SQLite WAL & JSONB | `PDTI-DATA` | `[██████████] 100%` | ✅ Concluído | `001_init_postgres.sql` + SQLite WAL com auto-seed de `32` work items reais (`PDTI`/`PLI`/`PTI`) + migrador [scripts/migrate_jira.py](file:///c:/Users/luiz.pinheiro/Desktop/MAIN-V3/PROJETOS/SYS-PLAN-SYS-TRACK/scripts/migrate_jira.py). |
| `T4` | Frontend React 19 + Design System `DASHBOARDS` + 5 Visões | `PDTI-WEB` | `[██████████] 100%` | ✅ Concluído | `apps/web` (`tsc` 0 erros, bundle `120 kB` gzip) com Dual Theme Permaneo, Pragmatic DnD, Resumo/SLA, Kanban, Grid 9 Colunas, Gantt e `PermaTrack`. |
| `T5` | IA do PermaTrack (`Gemini 2.5 Flash`) + Copiloto + `iaops_comum` | `PDTI-IA` | `[██████████] 100%` | ✅ Concluído | `services/ia-permatrack` (`23/23 pytest` + *Golden Evals* aprovados) com guarda `Faithfulness N0`, máscara PII e telemetria `interacoes.jsonl`. |
| `T6` | Infraestrutura Docker, Nginx SSE, CI/CD & Homologação E2E | `PDTI-OPS` | `[██████████] 100%` | ✅ Concluído | `deploy/`, `docker-compose.yml`, `.github/workflows/ci.yml` e [tests/e2e_full_stack.mjs](file:///c:/Users/luiz.pinheiro/Desktop/MAIN-V3/PROJETOS/SYS-PLAN-SYS-TRACK/tests/e2e_full_stack.mjs) (`7/7` suítes ao vivo aprovadas). |
| `T7` | Aprovação Gate 2, Deploy Produtivo & Cutover Jira | `PDTI-REL` | `[████░░░░░░] 40%` | 🚦 Gate 2 | Artefatos prontos; aguardando escolha do destino de deploy (Servidor `piqueclips` vs. GCP Cloud Run + Cloud SQL) e execução da migração `--live-jira`. |

---

## 3. Log Cronológico Desde a Abertura (Append-Only)

- **`2026-12-08` — Benchmark Empírico `A1 vs A2` & Decisão de Arquitetura (`ADR_001`):**
  - Comparação direta entre stack monolítica Python (`A1`) e Core `Go 1.26` + microserviço IA `Python 3.12` (`A2`).
  - `[VERIFICADO EM benchmark A1 vs A2 2026-12-08]`: O Core Go 1.26 venceu por **`89,4x`** no cálculo determinístico `N0` de SLA/horas úteis e atingiu **`100%` de entrega estável** no teste de carga `SSE` com **184 conexões simultâneas** (`< 5ms` de latência de broadcast).
  - Decisão travada (`ADR_001`): Separação estrita entre execução determinística/transacional (`apps/api-go`) e camada generativa/guardrails (`services/ia-permatrack`).
- **`2026-12-08` — Congelamento do Contrato Único (`docs/CONTRACT.md`):**
  - Definidos os 8 usuários reais da equipe Permaneo (`usr_vp`, `usr_cb`, `usr_gp`, `usr_vn`, `usr_la`, `usr_ip`, `usr_yr`, `usr_vw`), matriz RBAC (`viewer`, `edit`, `manager`, `admin`), schemas *no-code* (`statuses`, `custom_fields`), roll-up recursivo de `allocated_hours`, trava `422` para `requires_note`, e paleta `DASHBOARDS`.
- **`2026-12-08` — Entrega da Infraestrutura, CI/CD e Governança Documental (Squad DevOps & ITSM Docs):**
  - Criados `.gitignore` e `.env.example` sob blindagem estrita `POL-SEGREDOS`.
  - Criados `deploy/Dockerfile.api-go` (Go 1.26 -> Alpine 3.21), `deploy/Dockerfile.ia-permatrack` (Python 3.12 slim + `uv`), `deploy/Dockerfile.web` (Node 22 -> Nginx 1.27 Alpine), `deploy/nginx.conf` (SPA fallback + `proxy_buffering off` para `SSE`) e `docker-compose.yml` orquestrando `permaplan-db`, `permaplan-ia`, `permaplan-api` e `permaplan-web`.
  - Criado `.github/workflows/ci.yml` com `gitleaks`, `go test -race`, `ruff + pytest` e `tsc --noEmit + vite build`.
  - Publicados `RECAP.md`, `mapa.html`, `README.md`, `DevOps.md`, `DataOps.md`, `IAOps.md` e `MLOps.md`.

---

## 4. Insights de Gargalos e Riscos Ativos

1. **Buffering de `SSE` em proxies reversos:** Proxies padrão retêm chunks de `text/event-stream` e quebram atualizações em tempo real.
   - *Como destravar:* Mantidas as diretivas `proxy_buffering off; proxy_cache off; proxy_read_timeout 86400s;` em `deploy/nginx.conf`.
2. **Indisponibilidade ou ausência de `GEMINI_API_KEY`:** Sem chave configurada, chamadas externas ao `Gemini 2.5 Flash` falham.
   - *Como destravar:* O `apps/api-go` implementa fallback determinístico local para cálculo de horas e justificativa estruturada quando `IA_SERVICE_URL` ou `GEMINI_API_KEY` estão indisponíveis.
3. **Autenticação em Produção (`AUTH_MODE=production`):** O modo dev usa `AUTH_ALLOW_HEADER_SWITCH=true` (`X-User-Id`); produção exige OAuth/sessão assinada.
   - *Como destravar:* Preencher `SESSION_SECRET`, `GOOGLE_OAUTH_CLIENT_ID` e `GOOGLE_OAUTH_CLIENT_SECRET` via cofre antes do switch para `AUTH_MODE=production`.

---

## 5. Lacunas de Domínio Vinculadas

- **`LAC-OAUTH-PROD` (`DOMINIOS/PERMANEO/LACUNAS.md`):** Credenciais Google OAuth corporativas para `AUTH_MODE=production`.
- **`LAC-GEMINI-KEY` (`DOMINIOS/PERMANEO/LACUNAS.md`):** Chave `GEMINI_API_KEY` de produção alocada no cofre de segredos.
- **`LAC-OTEL-ENDPOINT` (`DOMINIOS/PERMANEO/LACUNAS.md`):** Endpoint OTLP corporativo (`OTEL_EXPORTER_OTLP_ENDPOINT`) para ingestão centralizada de spans `iaops_comum`.

---

## 6. Ponto de Retomada Literal (Próxima Ação)

- **Onde paramos:** Gate 2 — Infraestrutura Docker, Nginx SSE, pipeline CI/CD, mapa visual (`mapa.html`), `RECAP.md` e documentos de governança (`README.md`, `DevOps.md`, `DataOps.md`, `IAOps.md`, `MLOps.md`) concluídos.
- **Próximo passo imediato:** Aprovar o **Gate 2 (Deploy & QA E2E)** e subir os 4 containers via Docker Compose para validar healthchecks, migrations PostgreSQL, stream `SSE` pelo Nginx e fluxo completo `PermaPlan + PermaTrack`.
- **Arquivo / Comando alvo:** Executar `docker compose up -d --build` na raiz `c:\Users\luiz.pinheiro\Desktop\MAIN-V3\PROJETOS\SYS-PLAN-SYS-TRACK\`.
