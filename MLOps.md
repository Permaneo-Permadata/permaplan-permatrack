# MLOps — Decisão Arquitetural `ADR_001` & Dual-Plane V3 (`SYS-PLAN-SYS-TRACK`)

## 1. Separação Estrita Determinístico vs. Generativo (`ADR_001` V3)

| Domínio | Motor Responsável | Por que foi separado assim |
|---|---|---|
| Cálculo de minutos úteis (`seg-sex 09h-18h BRT`), pausa em `BLOCKED`, rateio `<= 8.0h/dia`, roll-up recursivo de `allocated_hours`, **Gantt CPM** e RBAC | **Determinístico `N0` (`apps/api-go`, Go 1.26)** | Zero variância, auditabilidade matemática exata e **`89,4x` mais rápido** no benchmark `A1 vs A2` com **`100%` de estabilidade** em 184 conexões `SSE`. |
| Planejador IA **WBS**, **Predição SLA**, síntese factual de justificativas de worklog e respostas do Copiloto | **Generativo Dual-Plane (`services/ia-permatrack`, `Gemini 3.8 Flash` + `Gemini 4 Hydrogen`)** | Tarefa semântica sobre fatos pré-computados, orquestrada sob `Orchestrator Carbon/Neon` e isolada via HTTP interno (`:8090`) com timeout e fallback determinístico `N0`. |

## 2. Política de Modelos & Eval Contínuo

- **Zero treinamento local em produção:** Não há fine-tuning ou treino de pesos no runtime; a inteligência analítica apoia-se em *grounding* estrito sobre o `issue_activity_ledger`, `dependencies` e o schema *no-code* do espaço.
- **Critério de Promoção de Prompts/Modelos:** Qualquer alteração de prompt ou troca de `GEMINI_MODEL` deve passar pela suíte `pytest` em `services/ia-permatrack` e pela suíte `e2e-full-stack` no CI validando:
  1. Presença de `cited_codes` reais do payload de entrada.
  2. Aderência numérica (`Faithfulness N0`) sem invenção de horas ou tickets inexistentes.
  3. Latência compatível com resposta interativa no `PermaTrack`, `Planejador WBS` e `Copiloto`.
