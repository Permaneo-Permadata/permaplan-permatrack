# DataOps — Modelo de Dados, Persistência Dual & Linhagem (`SYS-PLAN-SYS-TRACK`)

## 1. Persistência Dual (`PostgreSQL 16` + `SQLite WAL`)

- **Produção (`DATABASE_URL`):** PostgreSQL 16 via `pgx/v5`, DDL versionado em `apps/api-go/migrations/001_init_postgres.sql`, com suporte nativo a colunas `JSONB` para `custom_values` e `options` *no-code*.
- **Desenvolvimento Zero-Setup (`SQLITE_PATH=./data/permaplan.db`):** SQLite em modo `WAL` via `modernc.org/sqlite` (sem CGO), executando auto-seed idempotente dos espaços `PDTI`, `PLI` e `PTI` e dos 8 colaboradores oficiais da Permaneo no primeiro boot.

## 2. Entidades Principais & Regras de Integridade

| Entidade | Chave / Identificador | Regras Críticas |
|---|---|---|
| `users` | `id` (`usr_vp`..`usr_vw`) | Papéis `viewer`, `edit`, `manager`, `admin`. Trava *Anti-Lockout* impede desativar/rebaixar o último `admin`. |
| `spaces` | `key` (`PDTI`, `PLI`, `PTI`) | Contêiner isolado de colunas *no-code*, campos customizados e tickets. |
| `space_statuses` | `(space_key, key)` | Define `sla_behavior` (`none`, `active`, `paused`, `review`, `completed`), `requires_note` e `wip_limit`. |
| `custom_field_defs` | `(space_key, field_key)` | Tipos `text`, `number`, `enum`, `date`, `boolean` propagados imediatamente para Ticket Studio e Grid. |
| `work_items` | `id`, `code` (`PDTI-246`) | Hierarquia 3 níveis (`Epic` -> `Task`/`Story`/`Bug` -> `Sub-task`), `lexorank` para ordenação e `custom_values` (`JSONB`). |
| `issue_activity_ledger` | `id`, `item_id`, `created_at` | **Append-only**: registra cada criação, transição de status, comentário e alteração de horas. |
| `permatrack_worklogs` | `id`, `assignee_id`, `target_date` | Ciclo de aprovação: `draft` -> `confirmed_by_user` -> `approved_by_manager`. |

## 3. Linhagem de Horas & Auditoria (Data Lineage)

```text
[issue_activity_ledger (append-only)]
        │
        ▼ (Motor Determinístico N0: seg-sex 09h-18h BRT, pausa em BLOCKED)
[active_business_mins / blocked_business_mins + rateio <= 8.0h/dia]
        │
        ▼ (Persistência + Justificativa Factual IA)
[permatrack_worklogs (draft -> confirmed_by_user -> approved_by_manager)]
        │
        ▼ (Roll-up Recursivo Obrigatório)
[work_items.allocated_hours = folha ? direct_hours : SUM(children.allocated_hours)]
```

- Toda justificativa gerada no `PermaTrack` e toda resposta do `Copiloto` rastreiam exatamente os `code`s (`PDTI-XXX`) e eventos do `issue_activity_ledger` que originaram o número.
