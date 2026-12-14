# `ia-permatrack` — Microsserviço Cognitivo (`PermaTrack` + `Copiloto Permaneo`)

Serviço FastAPI na porta `8090` responsável pela síntese factual de apontamentos de horas (`POST /v1/justify-worklog`), respostas executivas do Copiloto (`POST /v1/copilot-ask`), guardrails determinísticos `N0` (máscara de PII, validação de *Faithfulness* contra alucinação de códigos e imutabilidade matemática de horas) e telemetria compatível com `permai-agentes.agent_telemetria`.
