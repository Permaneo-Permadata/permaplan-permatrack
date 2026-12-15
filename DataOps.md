# DataOps — Modelo de Dados, Jira Incremental & BigQuery Warehouse (`SYS-PLAN-SYS-TRACK`)

## 1. Persistência Dual (`PostgreSQL 16` + `SQLite WAL`)

- **Produção (`DATABASE_URL`):** PostgreSQL 16 via `pgx/v5`, DDL versionado em `apps/api-go/migrations/001_init_postgres.sql`, com suporte nativo a colunas `JSONB` para `custom_values`, `dependencies` e `payload`.
- **Desenvolvimento Zero-Setup (`SQLITE_PATH=./data/permaplan.db`):** SQLite em modo `WAL` via `modernc.org/sqlite` (sem CGO), executando auto-seed idempotente dos espaços `PDTI`, `PLI` e `PTI` e dos **17 colaboradores oficiais** da Permaneo no primeiro boot.

## 2. Entidades Principais & Regras de Integridade

| Entidade | Chave / Identificador | Regras Críticas |
|---|---|---|
| `users` | `id` (`usr_vp`..`usr_ra`) | Main Admins imutáveis (`usr_vp`, `usr_gp`), papéis globais (`admin`, `manager`, `edit`, `viewer`) e trava *Anti-Lockout*. |
| `spaces` / `space_memberships` | `key` (`PDTI`, `PLI`, `PTI`, `COM`, `FIN`) | Isolamento Zero-Trust por espaço com papéis `space_admin`, `editor` e `user`. |
| `space_statuses` / `space_priorities` | `(space_key, key)` | Colunas e prioridades *no-code* editáveis/excluíveis com migração segura de cards e `requires_note` (`422` em `BLOCKED`). |
| `work_items` | `id`, `code` (`PDTI-246`) | Hierarquia 3 níveis (`Epic` -> `Task`/`Story`/`Bug` -> `Sub-task`), `lexorank`, `dependencies` (Gantt CPM) e `custom_values` (`JSONB`). |
| `issue_activity_ledger` | `id`, `item_id`, `created_at` | **Append-only**: registra cada criação, transição de status, comentário e alteração de horas. |
| `permatrack_worklogs` | `id`, `assignee_id`, `work_date` | Ciclo de aprovação: `draft` -> `confirmed_by_user` -> `approved_by_manager`. |

## 3. Ingestão Incremental do Jira (`scripts/migrate_jira.py`)

- Diretório completo dos 17 colaboradores mapeados (`usr_vp`, `usr_gp`, `usr_cb`, `usr_vn`, `usr_la`, `usr_ls`, `usr_ip`, `usr_yr`, `usr_vw`, `usr_land`, `usr_lm`, `usr_vm`, `usr_fs`, `usr_fb`, `usr_ms`, `usr_cm`, `usr_ra`).
- Suporte a captura incremental via `--since-days N` (`JQL: updated >= -Nd`) no modo `--live-jira`, além de `--from-snapshot` para execução determinística offline.

## 4. Exportação de Linhagem para BigQuery / `permadata` (`scripts/export_bigquery_lineage.py`)

```text
[SQLite WAL / PostgreSQL 16]
  ├── work_items
  ├── issue_activity_ledger
  └── permatrack_worklogs
        │
        ▼ (N0 Python — scripts/export_bigquery_lineage.py)
  [NDJSON local (--dry-run) / Massa sintética (--demo)]
        │
        ▼ (--load-bigquery via google-cloud-bigquery)
  [BigQuery: <BIGQUERY_PROJECT_ID>.<BIGQUERY_DATASET>.*]
```
