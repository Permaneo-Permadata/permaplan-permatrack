# IAOps — Arquitetura Dual-Plane V3, Guardrails & Telemetria (`SYS-PLAN-SYS-TRACK`)

## 1. Orquestração Dual-Plane V3 (`Control Plane` vs `Execution Plane`)

- **Control Plane (`Orchestrator Carbon` / `Orchestrator Neon`):** Planejamento de DAGs, decomposição de escopo, Join-Gate QA e governança arquitetural.
- **Execution Plane (`Gemini 3.8 Flash` + `Gemini 4 Hydrogen`):**
  - `Gemini 3.8 Flash`: triagem rápida, classificação e síntese leve de baixa latência.
  - `Gemini 4 Hydrogen`: engenharia profunda, geração estruturada de **WBS no Planejador IA**, análise de **Predição SLA**, justificativas de `PermaTrack` (`POST /v1/justify-worklog`) e Copiloto (`POST /v1/copilot-ask`).
  - `N0` Determinístico (Python/Go): cálculos matemáticos de horas úteis, caminho crítico **Gantt CPM**, validações de schema e guardrails (`0 tokens`).

## 2. Guardrails & `Faithfulness N0`

1. **Bloqueio de Alucinação Numérica (`Faithfulness N0`):** A IA recebe os valores exatos de `allocated_hours`, `active_business_mins`, `blocked_business_mins` e `sla_status` calculados pelo Go. O validador `N0` verifica que códigos citados (`PDTI-XXX`) e horas mencionadas pertencem ao contexto auditado antes de retornar a resposta.
2. **Máscara PII & Isolamento de Contexto:** Apenas o subconjunto enxuto do espaço ativo é enviado no prompt (zero vazamento entre espaços ou credenciais).
3. **Fallback Gracioso:** Se `services/ia-permatrack` ou a API externa do Gemini estiverem offline, `apps/api-go` e o motor determinístico local mantêm disponibilidade de `100%`.

## 3. Telemetria & Observabilidade (`iaops_comum` / OpenTelemetry)

Cada chamada em `services/ia-permatrack` emite telemetria estruturada em `interacoes.jsonl` compatível com OpenTelemetry (`OTEL_EXPORTER_OTLP_ENDPOINT`):
- `latency_ms`: Tempo de execução fim-a-fim da inferência.
- `model`: Identificador do modelo utilizado (`gemini-4-hydrogen`, `gemini-3.8-flash` ou `deterministic-n0-fallback`).
- `cited_codes`: Lista de tickets referenciados na resposta para auditoria de rastreabilidade.
- `faithfulness_status`: Resultado da verificação `N0` contra o ledger enviado.
