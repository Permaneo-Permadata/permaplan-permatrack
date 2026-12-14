# PermaPlan + PermaTrack (`SYS-PLAN-SYS-TRACK`)

Plataforma unificada de planejamento ágil *no-code* (**PermaPlan**) e extração automática de horas/SLA auditada por IA (**PermaTrack**), construída sob a arquitetura híbrida `ADR_001` (`Go 1.26` + `React 19` + `Python 3.12 / Gemini 2.5 Flash` + `PostgreSQL 16 / SQLite WAL`).

---

## Visão Rápida da Arquitetura

| Serviço | Diretório | Porta | Responsabilidade |
|---|---|---|---|
| `permaplan-web` | `apps/web` | `4174` (Docker) / `5173` (Dev) | SPA React 19 + TS (Design System `DASHBOARDS`, 4 visões *no-code*, `PermaTrack` e Copiloto) |
| `permaplan-api` | `apps/api-go` | `8080` | Core `PermaPlan`, RBAC, Motor `N0` SLA/Horas (`seg-sex 09h-18h BRT`), Hub `SSE`, SQLite/Postgres |
| `permaplan-ia` | `services/ia-permatrack` | `8090` | Justificativas factuais (`POST /v1/justify-worklog`), Copiloto (`POST /v1/copilot-ask`), guardrails `N0` |
| `permaplan-db` | — | `5432` | PostgreSQL 16-alpine (produção) com DDL em `apps/api-go/migrations/001_init_postgres.sql` |

---

## Como Subir via Docker (Ambiente Completo)

1. Crie o arquivo `.env` a partir do template seguro:
   ```bash
   cp .env.example .env
   ```
2. Ajuste `POSTGRES_PASSWORD`, `SESSION_SECRET` e (opcional) `GEMINI_API_KEY` no `.env`.
3. Suba toda a stack isolada:
   ```bash
   docker compose up -d --build
   ```
4. Acesse:
   - **Aplicação Web (via Nginx + Proxy SSE):** `http://localhost:4174`
   - **Healthcheck API Go:** `http://localhost:8080/api/health`
   - **Healthcheck IA Python:** `http://localhost:8090/v1/health`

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

## Documentação de Governança & Mapas

- **Mapa Interativo da Arquitetura:** [mapa.html](file:///c:/Users/luiz.pinheiro/Desktop/MAIN-V3/PROJETOS/SYS-PLAN-SYS-TRACK/mapa.html)
- **Recap Executivo & Progresso:** [RECAP.md](file:///c:/Users/luiz.pinheiro/Desktop/MAIN-V3/PROJETOS/SYS-PLAN-SYS-TRACK/RECAP.md)
- **Contrato Único de API:** [docs/CONTRACT.md](file:///c:/Users/luiz.pinheiro/Desktop/MAIN-V3/PROJETOS/SYS-PLAN-SYS-TRACK/docs/CONTRACT.md)
- **Operação & CI/CD:** [DevOps.md](file:///c:/Users/luiz.pinheiro/Desktop/MAIN-V3/PROJETOS/SYS-PLAN-SYS-TRACK/DevOps.md)
- **Dados & Linhagem:** [DataOps.md](file:///c:/Users/luiz.pinheiro/Desktop/MAIN-V3/PROJETOS/SYS-PLAN-SYS-TRACK/DataOps.md)
- **Guardrails & Telemetria IA:** [IAOps.md](file:///c:/Users/luiz.pinheiro/Desktop/MAIN-V3/PROJETOS/SYS-PLAN-SYS-TRACK/IAOps.md)
- **Separação Determinístico vs Generativo (`ADR_001`):** [MLOps.md](file:///c:/Users/luiz.pinheiro/Desktop/MAIN-V3/PROJETOS/SYS-PLAN-SYS-TRACK/MLOps.md)
