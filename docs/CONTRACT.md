# Contrato Arquitetural & API Unificada — `PermaPlan + PermaTrack` (`SYS-PLAN-SYS-TRACK`)

Este documento é a **Fonte Única da Verdade** compartilhada entre todas as Squads (`Backend Go`, `Frontend React/TS`, `IAOps Python` e `DevOps`). Todos os nomes de campos JSON, rotas, códigos HTTP e portas abaixo são **estritos e imutáveis**.

---

## 1. Topologia de Serviços & Portas

- **`apps/api-go` (Core `PermaPlan` + Motor `N0` SLA/Horas + Hub `SSE` + Auth RBAC):**
  - Porta padrão: `8080` (`PORT=8080`)
  - Banco de Produção: **PostgreSQL 16** (`DATABASE_URL=postgres://...` via `pgx/v5`, DDL em `apps/api-go/migrations/001_init_postgres.sql`)
  - Banco Local Zero-Setup (Dev/Testes sem Docker): **SQLite WAL** (`SQLITE_PATH=./data/permaplan.db` via `modernc.org/sqlite`), com auto-seed realista dos espaços `PDTI`, `PLI` e `PTI` no primeiro boot caso vazio.
  - Integração IA: chama `IA_SERVICE_URL` (`http://127.0.0.1:8090` por padrão) com fallback gracioso local se offline.
- **`services/ia-permatrack` (Agente `IA do PermaTrack` + `Copiloto Permaneo` + Telemetria `iaops_comum`):**
  - Porta padrão: `8090` (`PORT=8090`)
  - Endpoints internos consumidos pelo Backend Go:
    - `POST /v1/justify-worklog` (gera justificativa factual das horas e desvios de SLA a partir do Ledger + guarda `Faithfulness N0`)
    - `POST /v1/copilot-ask` (responde perguntas sobre os tickets/épicos/SLAs do espaço ativo)
    - `GET /v1/health`
- **`apps/web` (SPA `React 19 + TypeScript + Vite` — Identidade Visual Grupo Permaneo):**
  - Porta dev: `5173` (proxy `/api` -> `http://127.0.0.1:8080`)
  - Produção: servido via Nginx (`porta 80/4174`) com proxy reverso `/api` (incluindo suporte `SSE` sem buffering `proxy_buffering off;`) para `api-go:8080`.

---

## 2. Autenticação & RBAC (`HTTP 401` / `HTTP 403` Obrigatório no Backend)

- **Usuários Seedados Oficialmente (Espelho Real da Equipe Permaneo):**
  1. `usr_vp` — `Vinicius Pinheiro` (`vinicius.pinheiro@grupopermaneo.com.br`, `initials: "VP"`, `area: "Dados & IA"`, `role: "admin"`)
  2. `usr_cb` — `Claudio Brum` (`claudio.brum@grupopermaneo.com.br`, `initials: "CB"`, `area: "Dados & IA"`, `role: "admin"`)
  3. `usr_gp` — `Guilherme Pandur` (`guilherme.pandur@grupopermaneo.com.br`, `initials: "GP"`, `area: "Governança Dados"`, `role: "manager"`)
  4. `usr_vn` — `Vinicius Nascimento` (`vinicius.nascimento@grupopermaneo.com.br`, `initials: "VN"`, `area: "Dados & IA"`, `role: "edit"`)
  5. `usr_la` — `Lucas Abraão` (`lucas.abraao@grupopermaneo.com.br`, `initials: "LA"`, `area: "Dados & IA"`, `role: "edit"`)
  6. `usr_ip` — `Isabela Portella` (`isabela.portella@grupopermaneo.com.br`, `initials: "IP"`, `area: "Sistemas"`, `role: "edit"`)
  7. `usr_yr` — `Yuri` (`yuri@grupopermaneo.com.br`, `initials: "YR"`, `area: "Permatech"`, `role: "edit"`)
  8. `usr_vw` — `Convidado Leitura` (`leitura@grupopermaneo.com.br`, `initials: "CL"`, `area: "Comercial"`, `role: "viewer"`)

- **Transporte de Sessão / Identidade:**
  - Suporta login real `POST /api/auth/login` (`email` + `password`, cookie `HttpOnly` `permaplan_session` + token Bearer) **E**, quando `AUTH_ALLOW_HEADER_SWITCH=true` (modo dev/homologação local), aceita o header `X-User-Id: usr_vp` para testar instantaneamente os papéis `viewer`, `edit`, `manager` e `admin`. Em `AUTH_MODE=production`, apenas sessão autenticada / Google OAuth é aceita.
- **Matriz de Permissões Aplicada no Backend Go:**
  - `viewer`: Apenas `GET` (`403 Forbidden` em qualquer `POST`/`PATCH`/`PUT`/`DELETE` de tickets, colunas, campos, horas ou `/api/admin/*`).
  - `edit`: Cria e edita tickets, move cards no Kanban/Gantt/Grid, escreve descrições/comentários e confirma suas próprias horas no `PermaTrack`. Recebe `403 Forbidden` ao tentar criar/deletar colunas de fluxo, criar definições globais de campos customizados *no-code* (se restrito a gestor), aprovar horas como gestor ou acessar `/api/admin/users`.
  - `manager`: Tudo de `edit` + cria/reordena colunas de fluxo *no-code*, cria/reordena `custom_field_defs` *no-code* e aprova horas da equipe no `PermaTrack`. Recebe `403` apenas em `/api/admin/users` (exclusivo `admin`).
  - `admin`: Acesso total, incluindo gestão de usuários/papéis em `/api/admin/users` (com trava *Anti-Lockout*: proibido rebaixar/desativar o último `admin` ativo).

---

## 3. Contratos JSON das Rotas HTTP (`/api/*`)

### 3.1 Saúde, Sessão & Admin RBAC
- `GET /api/health` -> `{ "ok": true, "engine": "go-1.26", "db_driver": "sqlite|postgres", "sse_clients": 0 }`
- `GET /api/me` -> `{ "user": User, "users_directory": User[] }`
- `POST /api/auth/login` -> `{ "email": "...", "password": "..." }` -> `{ "ok": true, "token": "...", "user": User }`
- `GET /api/admin/users` *(somente `admin`, senão `403`)* -> `{ "users": User[], "audit_log": AuditEntry[] }`
- `POST /api/admin/users` *(somente `admin`)* -> cria novo colaborador
- `PATCH /api/admin/users/{id}` *(somente `admin`)* -> altera `role` (`viewer` | `edit` | `manager` | `admin`) ou `active` (`bool`)

### 3.2 Espaços & Metadados *No-Code* (Colunas Kanban + Campos Customizados)
- `GET /api/spaces` -> `{ "spaces": Space[] }`
  - `Space`: `{ "id": "sp_pdti", "key": "PDTI", "name": "Permadata - Plataforma de Dados V.2", "description": "..." }` (Seeds: `PDTI`, `PLI`, `PTI`).
- `GET /api/spaces/{spaceKey}/schema` -> retorna a configuração *No-Code* completa do espaço:
  ```json
  {
    "space": { "id": "sp_pdti", "key": "PDTI", "name": "Permadata - Plataforma de Dados V.2" },
    "statuses": [
      { "id": "st_blocked", "key": "BLOCKED", "label": "BLOCKED", "color": "#de6f6f", "position": 100, "sla_behavior": "paused", "requires_note": true, "wip_limit": 0 },
      { "id": "st_backlog", "key": "BACKLOG", "label": "Backlog", "color": "#5b9bd5", "position": 200, "sla_behavior": "none", "requires_note": false, "wip_limit": 0 },
      { "id": "st_todo", "key": "TODO", "label": "TAREFAS PENDENTES", "color": "#9c7bd1", "position": 300, "sla_behavior": "none", "requires_note": false, "wip_limit": 0 },
      { "id": "st_progress", "key": "IN_PROGRESS", "label": "In Progress", "color": "#67aee0", "position": 400, "sla_behavior": "active", "requires_note": false, "wip_limit": 5 },
      { "id": "st_review", "key": "VALIDATION", "label": "EM VALIDAÇÃO", "color": "#deb959", "position": 500, "sla_behavior": "review", "requires_note": false, "wip_limit": 0 },
      { "id": "st_done", "key": "DONE", "label": "CONCLUÍDO", "color": "#a8d166", "position": 600, "sla_behavior": "completed", "requires_note": false, "wip_limit": 0 }
    ],
    "custom_fields": [
      { "id": "cf_comp", "field_key": "componente", "label": "Componente", "field_type": "text", "required": false, "options": [], "position": 100, "show_in_grid": true, "show_in_ticket": true },
      { "id": "cf_demanda", "field_key": "tipo_demanda", "label": "Tipo de Demanda", "field_type": "enum", "required": false, "options": ["Evolução", "Governança", "IAOps", "Sustentação", "Migração"], "position": 200, "show_in_grid": true, "show_in_ticket": true },
      { "id": "cf_sp", "field_key": "story_points", "label": "Complexidade (SP)", "field_type": "number", "required": false, "options": [], "position": 300, "show_in_grid": false, "show_in_ticket": true }
    ]
  }
  ```
- `POST /api/spaces/{spaceKey}/statuses` *(permissão `manager` ou `admin`)* -> cria nova coluna *No-Code*
- `PATCH /api/spaces/{spaceKey}/statuses/reorder` *(permissão `manager` ou `admin`)* -> `{ "ordered_ids": ["st_blocked", ...] }` (reordena colunas via *clica e arrasta*)
- `PATCH /api/spaces/{spaceKey}/statuses/{statusId}` *(permissão `manager` ou `admin`)* -> altera `label`, `color`, `sla_behavior`, `requires_note`, `wip_limit`
- `POST /api/spaces/{spaceKey}/custom-fields` *(permissão `manager` ou `admin`)* -> cria novo campo *No-Code* (`text` | `number` | `enum` | `date` | `boolean`) que aparece imediatamente no `Ticket Studio` e na `Grid` (`[+ Coluna]`)!
- `PATCH /api/spaces/{spaceKey}/custom-fields/reorder` *(permissão `manager` ou `admin`)* -> reordena campos no *Ticket Builder* / *Grid*.

### 3.3 Work Items (Tickets em 3 Níveis: `Epic` -> `Task`/`Story`/`Bug` -> `Sub-task`)
- **Objeto `WorkItem`:**
  ```json
  {
    "id": "wi_246",
    "space_key": "PDTI",
    "code": "PDTI-246",
    "parent_id": null,
    "parent_code": "",
    "parent_title": "",
    "level": 0,
    "item_type": "Epic",
    "title": "E7 - Evolução com IA (Revisão de PR)",
    "description": "## Objetivo\nAutomatizar detecção semântica de métricas...",
    "area": "Dados & IA",
    "assignee_id": "usr_vn",
    "assignee_name": "Vinicius Nascimento",
    "assignee_initials": "VN",
    "status": "TODO",
    "priority": "medium",
    "lexorank": 1000.0,
    "start_date": "2026-12-01",
    "due_date": "2027-01-16",
    "created_at": "2026-06-17T16:57:00Z",
    "updated_at": "2026-12-08T14:23:00Z",
    "estimated_hours": 24.0,
    "direct_hours": 0.0,
    "allocated_hours": 14.5,
    "sla_target_hours": 40.0,
    "active_business_mins": 520,
    "blocked_business_mins": 120,
    "sla_status": "on_track",
    "blocked_reason": "",
    "custom_values": { "componente": "dbt-gold", "tipo_demanda": "IAOps", "story_points": 13 },
    "dependencies": ["wi_147"],
    "progress_breakdown": { "done_pct": 40, "active_pct": 35, "todo_pct": 25, "children_count": 3 },
    "children": []
  }
  ```
  *(Regra Crítica: Quando `children` não é vazio, `allocated_hours` é sempre o **roll-up recursivo** da soma dos filhos; nas folhas sem filhos, `allocated_hours == direct_hours`).*

- `GET /api/spaces/{spaceKey}/items` (aceita `?search=`, `?assignee_id=`, `?status=`, `?area=`) -> `{ "flat_items": WorkItem[], "tree_items": WorkItem[], "total_count": 42, "total_rollup_hours": 186.5 }`
- `GET /api/items/{itemId}` -> `{ "item": WorkItem, "comments": Comment[], "ledger": LedgerEvent[], "subtasks": WorkItem[] }`
- `POST /api/spaces/{spaceKey}/items` *(permissão `edit`+)* -> cria Épico, Task, Story, Bug ou Sub-task (calcula `code` sequencial automático ex.: `PDTI-479` e grava evento inicial no `issue_activity_ledger`).
- `PATCH /api/items/{itemId}` *(permissão `edit`+)* -> atualiza qualquer campo nativo (`title`, `description`, `area`, `assignee_id`, `status`, `priority`, `lexorank`, `start_date`, `due_date`, `direct_hours`, `estimated_hours`, `parent_id`, `dependencies`, `custom_values`, `note`).
  - Se `status` mudar para um status com `requires_note == true` (ex.: `BLOCKED`) e `note` / `blocked_reason` estiver vazio -> retorna **`422 Unprocessable Entity`**.
  - Emite evento `SSE` imediato `{ "type": "item_updated", "space_key": "PDTI", "item_id": "..." }` para todos os clientes conectados!
- `POST /api/items/{itemId}/comments` *(permissão `edit`+)* -> `{ "body": "Texto markdown..." }` -> grava comentário + entrada no `issue_activity_ledger` + emite `SSE`.
- `DELETE /api/items/{itemId}` *(permissão `manager` ou `admin`)* -> soft-archive (`archived_at`).

### 3.4 Aba 1: `Resumo + SLA + Alocação de Horas`
- `GET /api/spaces/{spaceKey}/overview` ->
  ```json
  {
    "kpis_7d": {
      "completed_7d": 12,
      "updated_7d": 28,
      "created_7d": 9,
      "due_next_7d": 7
    },
    "total_items": 42,
    "by_status": [{ "key": "DONE", "label": "CONCLUÍDO", "color": "#a8d166", "count": 14 }],
    "by_type": [{ "type": "Sub-task", "count": 18 }, { "type": "Task", "count": 16 }, { "type": "Epic", "count": 6 }, { "type": "Bug", "count": 2 }],
    "by_assignee": [{ "assignee_id": "usr_vn", "name": "Vinicius Nascimento", "initials": "VN", "count": 15, "allocated_hours": 38.5 }],
    "sla_summary": {
      "on_track_count": 31,
      "at_risk_count": 6,
      "breached_count": 5,
      "compliance_pct": 88.1,
      "avg_active_hours": 9.4,
      "avg_blocked_hours": 2.1
    },
    "hours_by_area": [{ "area": "Dados & IA", "hours": 112.5 }, { "area": "Comercial", "hours": 34.0 }],
    "widget_order": ["kpis_7d", "donuts_row", "sla_health", "hours_allocation"]
  }
  ```
- `PUT /api/spaces/{spaceKey}/overview-layout` *(permissão `edit`+)* -> `{ "widget_order": [...] }` (salva a ordem *clica e arrasta* dos blocos da aba Resumo).

### 3.5 Módulo `PermaTrack` (Extração de Horas + SLA + Justificativa IA) & `Copiloto IA`
- `GET /api/permatrack/worklogs?space_key=PDTI&assignee_id=` -> retorna os apontamentos (`draft` sugeridos pela IA + `confirmed_by_user` + `approved_by_manager`) com resumo de carga e SLA.
- `POST /api/permatrack/generate-drafts` *(permissão `edit`+)* -> `{ "space_key": "PDTI", "assignee_id": "usr_vp", "target_date": "2026-12-08" }`
  - O Backend Go executa o cálculo determinístico `N0` de minutos úteis (`seg-sex 09h-18h BRT`, pausando em `BLOCKED`) e rateio proporcional até `8.0h/dia` sobre os tickets movidos/comentados pelo colaborador, chama `services/ia-permatrack` (`POST /v1/justify-worklog`) para redigir a justificativa factual das horas e eventuais desvios de SLA, e persiste os rascunhos em `permatrack_worklogs`!
- `PATCH /api/permatrack/worklogs/{worklogId}` *(permissão `edit`+ p/ confirmar próprio; `manager`/`admin` p/ `approved_by_manager`)* -> `{ "allocated_hours": 4.0, "final_justification": "...", "approval_status": "confirmed_by_user" | "approved_by_manager" }` (atualiza também as horas do ticket correspondente e emite `SSE`).
- `POST /api/copilot/ask` -> `{ "space_key": "PDTI", "question": "Quais épicos estão com risco de SLA ou bloqueados?" }` -> encaminha contexto enxuto auditado ao serviço Python IA (`POST /v1/copilot-ask`) e retorna `{ "answer_markdown": "...", "cited_codes": ["PDTI-186", "PDTI-246"], "model": "gemini-2.5-flash", "latency_ms": 420 }`.

### 3.6 Tempo Real (`SSE`)
- `GET /api/events` -> Stream `text/event-stream` enviando `data: {"type":"connected"}\n\n` no início e eventos JSON (`item_updated`, `schema_updated`, `worklog_updated`) em tempo real (< 5ms).

---

## 4. Tokens Obrigatórios de Identidade Visual Grupo Permaneo (`DASHBOARDS`)

O Frontend em `apps/web` aplica fielmente os tokens abaixo (proibido usar cinza padrão Atlassian):
- Fonte: `'Raleway', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif`
- Dark Theme (`[data-theme="dark"]` — padrão inicial):
  - `--bg-deep: #0b1528`, `--surface: #101d35`, `--surface-2: #162644`, `--surface-elevated: #1e3154`
  - `--brand-sage: #a8d166`, `--brand-sage-soft: #bada82`, `--brand-bronze: #d99d5e`
  - `--text: #f6f7f0`, `--muted: #b3c0d4`, `--border: rgba(168, 209, 102, 0.20)`
- Light Theme (`[data-theme="light"]`):
  - `--bg-deep: #f5f3ec`, `--surface: #fcfbf7`, `--surface-2: #ece8dc`, `--surface-elevated: #e2ddd0`
  - Sidebar esquerda permanece em Navy Institucional (`#0e192d` / `#101d35`) com `/brand/logo.svg` e `/brand/favicon.svg`.
  - `--text: #101d35`, `--muted: #435066`, `--border: rgba(16, 29, 53, 0.16)`
- Paleta Analítica Pastel Viva (Donuts, Barras Gantt e Pílulas):
  - `#a8d166` (Lime/Sage), `#74b878` (Green), `#5b9bd5` (Blue), `#67aee0` (Azure), `#9c7bd1` (Purple), `#e39359` (Orange), `#deb959` (Yellow), `#de6f6f` (Red).
