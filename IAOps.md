# IAOps — Guardrails, Faithfulness N0 & Telemetria (`SYS-PLAN-SYS-TRACK`)

## 1. Papel da Camada Generativa (`services/ia-permatrack`)

A IA atua exclusivamente como camada de síntese textual e copiloto analítico sobre dados já calculados e auditados pelo Core Go:
- **`POST /v1/justify-worklog`**: Redige a justificativa factual das horas rateadas e eventuais desvios de SLA a partir do `issue_activity_ledger`.
- **`POST /v1/copilot-ask`**: Responde perguntas operacionais sobre o espaço ativo (`PDTI`, `PLI`, `PTI`), citando obrigatoriamente os códigos oficiais (`cited_codes`, ex.: `PDTI-246`).
- **Modelo Padrão:** `gemini-2.5-flash` (configurável via `GEMINI_MODEL`).

## 2. Guardrails & `Faithfulness N0`

1. **Bloqueio de Alucinação Numérica (`Faithfulness N0`):** A IA recebe os valores exatos de `allocated_hours`, `active_business_mins`, `blocked_business_mins` e `sla_status` calculados pelo Go. O validador `N0` verifica que códigos citados (`PDTI-XXX`) e horas mencionadas pertencem ao contexto auditado antes de retornar a resposta.
2. **Isolamento de Contexto:** Apenas o subconjunto enxuto do espaço ativo é enviado no prompt (zero vazamento entre espaços ou credenciais).
3. **Fallback Gracioso:** Se `services/ia-permatrack` ou a API externa do Gemini estiverem offline, `apps/api-go` gera justificativas determinísticas estruturadas a partir do ledger, mantendo disponibilidade de `100%` no fluxo de apontamento.

## 3. Telemetria & Observabilidade (`iaops_comum` / OpenTelemetry)

Cada chamada em `services/ia-permatrack` emite telemetria estruturada compatível com OpenTelemetry (`OTEL_EXPORTER_OTLP_ENDPOINT`):
- `latency_ms`: Tempo de execução fim-a-fim da inferência.
- `model`: Identificador do modelo utilizado (`gemini-2.5-flash` ou `fallback-deterministic`).
- `cited_codes`: Lista de tickets referenciados na resposta para auditoria de rastreabilidade.
- `faithfulness_status`: Resultado da verificação `N0` contra o ledger enviado.
