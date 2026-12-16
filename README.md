# PermaPlan + PermaTrack (`SYS-PLAN-SYS-TRACK`)

Plataforma unificada de planejamento ágil *no-code* (**PermaPlan**) e extração automática de horas/SLA auditada por IA (**PermaTrack**), construída sob a arquitetura **V3 Dual-Plane (`ADR_001`)**: `Go 1.26` + `React 19` + `Python 3.12 (Gemini 3.8 Flash / Gemini 4 Hydrogen + Orchestrator Carbon/Neon)` + `PostgreSQL 16 / SQLite WAL`.

---

## Visão Rápida da Arquitetura V3

| Serviço | Diretório | Porta | Responsabilidade |
|---|---|---|---|
| `permaplan-web` | `apps/web` | `4174` (Nginx `:8080`) / `5173` (Dev) | SPA React 19 + TS (Design System `DASHBOARDS`, Kanban, Grid, **Gantt CPM**, **Planejador IA WBS**, **Predição SLA**, `PermaTrack` e Copiloto) |
| `permaplan-api` | `apps/api-go` | `127.0.0.1:8080` | Core `PermaPlan`, IAM Google + Multi-Espaço, Motor `N0` SLA/Horas (`seg-sex 09h-18h BRT`), Hub `SSE`, SQLite/Postgres |
| `permaplan-ia` | `services/ia-permatrack` | `8090` (interno) | Dual-Plane IA (`Gemini 3.8 Flash` / `Gemini 4 Hydrogen`), Justificativas (`POST /v1/justify-worklog`), Copiloto (`POST /v1/copilot-ask`), guardrails `N0` |
| `permaplan-db` | — | `5432` (interno) | PostgreSQL 16-alpine (produção) com DDL em `apps/api-go/migrations/001_init_postgres.sql` |

---

## Como Subir via Docker (Hardened P0)

1. Crie o arquivo `.env` a partir do template seguro:
   ```bash
   cp .env.example .env
   ```
2. Preencha `POSTGRES_PASSWORD`, `SESSION_SECRET`, credenciais Google OAuth e `GEMINI_API_KEY` no `.env`.
   - Por padrão, `docker-compose.yml` sobe com `AUTH_MODE=production` e `AUTH_ALLOW_HEADER_SWITCH=false`.
   - `permaplan-ia` (`:8090`) e `permaplan-db` (`:5432`) não têm portas expostas publicamente; `permaplan-api` vincula apenas em `127.0.0.1:8080`.
3. Suba toda a stack isolada:
   ```bash
   docker compose up -d --build
   ```
4. Acesse:
   - **Aplicação Web (via Nginx não-root + Proxy SSE + Headers de Segurança):** `http://localhost:4174`
   - **Healthcheck API Go (local):** `http://127.0.0.1:8080/api/health`

Consulte o guia completo VM `piqueclips` vs GCP Cloud Run em [deploy/cloudrun/README_DEPLOY.md](file:///c:/Users/luiz.pinheiro/Desktop/MAIN-V3/PROJETOS/SYS-PLAN-SYS-TRACK/deploy/cloudrun/README_DEPLOY.md).

---

## Como Subir Localmente (Zero-Setup sem Docker)

### 1. Backend Go (`SQLite WAL` automático com auto-seed `PDTI`, `PLI`, `PTI`)
```bash
cd apps/api-go
go run ./cmd/server
```
### 2. Serviço IA PermaTrack (Opcional — Go possui fallback determinístico)
```bash
cd services/ia-permatrack
uv sync
uv run uvicorn app.main:app --host 127.0.0.1 --port 8090
```
### 3. Frontend React 19 + Vite
```bash
cd apps/web
npm ci
npm run dev
```
Acesse `http://localhost:5173` (proxy `/api` -> `http://127.0.0.1:8080`).

---

## DataOps & E2E Cross-Platform

- **Migração Jira Incremental (`N0`):** `python scripts/migrate_jira.py --live-jira --since-days 7 --dry-run`
- **Exportação Linhagem BigQuery (`N0`):** `python scripts/export_bigquery_lineage.py --demo --dry-run`
- **Homologação E2E Cross-Platform (Windows/Linux/macOS):** `node tests/e2e_full_stack.mjs`

---

## Documentação de Governança & Mapas

- **Mapa Interativo da Arquitetura (100% Offline):** [mapa.html](file:///c:/Users/luiz.pinheiro/Desktop/MAIN-V3/PROJETOS/SYS-PLAN-SYS-TRACK/mapa.html)
- **Recap Executivo & Progresso:** [RECAP.md](file:///c:/Users/luiz.pinheiro/Desktop/MAIN-V3/PROJETOS/SYS-PLAN-SYS-TRACK/RECAP.md)
- **Contrato Único de API:** [docs/CONTRACT.md](file:///c:/Users/luiz.pinheiro/Desktop/MAIN-V3/PROJETOS/SYS-PLAN-SYS-TRACK/docs/CONTRACT.md)
- **Estratégia Mobile & PWA (`ADR_002`):** [docs/ADR_002_MOBILE_STRATEGY.md](file:///c:/Users/luiz.pinheiro/Desktop/MAIN-V3/PROJETOS/SYS-PLAN-SYS-TRACK/docs/ADR_002_MOBILE_STRATEGY.md)
- **Guia Deploy VM vs Cloud Run:** [deploy/cloudrun/README_DEPLOY.md](file:///c:/Users/luiz.pinheiro/Desktop/MAIN-V3/PROJETOS/SYS-PLAN-SYS-TRACK/deploy/cloudrun/README_DEPLOY.md)
- **Operação & CI/CD:** [DevOps.md](file:///c:/Users/luiz.pinheiro/Desktop/MAIN-V3/PROJETOS/SYS-PLAN-SYS-TRACK/DevOps.md)
- **Dados & Linhagem:** [DataOps.md](file:///c:/Users/luiz.pinheiro/Desktop/MAIN-V3/PROJETOS/SYS-PLAN-SYS-TRACK/DataOps.md)
- **Guardrails & Telemetria IA:** [IAOps.md](file:///c:/Users/luiz.pinheiro/Desktop/MAIN-V3/PROJETOS/SYS-PLAN-SYS-TRACK/IAOps.md)
- **Separação Determinístico vs Generativo (`ADR_001`):** [MLOps.md](file:///c:/Users/luiz.pinheiro/Desktop/MAIN-V3/PROJETOS/SYS-PLAN-SYS-TRACK/MLOps.md)
