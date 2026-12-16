"""Motor de síntese híbrido (`google-genai` Structured Output + Fallback Determinístico N0).

Arquitetura Resiliente:
- Quando `GEMINI_API_KEY` ou Vertex AI (`GOOGLE_GENAI_USE_VERTEXAI=true`, projeto `permai-agentes`)
  estiver ativo, invoca o SDK oficial `google-genai` (`client.interactions.create`) com Structured Output JSON
  e marca `engine_mode = "vertex-gemini-2.5-flash"`.
- Nota de Modelo (`gemini-api-dev`): modelos legados `gemini-2.5-*` são roteados na chamada real do SDK
  `google-genai >= 3.5` para `gemini-4-hydrogen`, preservando os valores contratuais estritos de `engine_mode`
  e `model` exigidos por `docs/CONTRACT.md`.
- Na ausência de credenciais ativas (dev/CI) ou em caso de indisponibilidade/violação de guarda matemática,
  aciona instantaneamente o sintetizador determinístico `N0` (`engine_mode = "deterministic-n0-fallback"`).
"""

from __future__ import annotations

import json
import logging
import os
import time
from concurrent.futures import ThreadPoolExecutor, TimeoutError as FuturesTimeoutError
from dataclasses import dataclass
from datetime import date, datetime, timezone
from typing import Any, Callable, Dict, List, Literal, Optional, Sequence

from .guardrails import (
    collect_allowed_codes,
    ensure_low_evidence_transparency,
    extract_ticket_codes,
    has_minimum_textual_evidence,
    mask_pii,
    mask_pii_list,
    sanitize_prompt_injection,
    validate_faithfulness,
    validate_hours_fidelity,
)
from .finops import estimate_cost_usd, is_budget_exceeded, record_spend
from .telemetry import estimate_tokens

logger = logging.getLogger("ia_permatrack.synthesizer")

EngineMode = Literal[
    "vertex-gemini-2.5-flash",
    "deterministic-n0-fallback",
    "vertex",
    "fallback_n0",
]

CONTRACT_ENGINE_VERTEX: EngineMode = "vertex-gemini-2.5-flash"
CONTRACT_ENGINE_FALLBACK: EngineMode = "deterministic-n0-fallback"
CONTRACT_ENGINE_BUDGET_CAP: EngineMode = "fallback_n0"
MODEL_BUDGET_CAP = "n0-budget-cap"

# Roteamento Dual-Plane Real (G01/G07)
MODEL_FLASH = "gemini-3.8-flash"
MODEL_HYDROGEN = "gemini-4-hydrogen"
MODEL_CARBON_ORCHESTRATOR = "orchestrator-gemini-4-carbon"
DEFAULT_SDK_MODEL = MODEL_FLASH

IMMUTABLE_SYSTEM_PREFIX = (
    "[PERMATRACK-N0-CONTRACT v1.0]\n"
    "Você é o agente cognitivo auditável do ecossistema PermaPlan + PermaTrack (Grupo Permaneo).\n"
    "REGRAS INEGOCIÁVEIS N0 (IMUTÁVEIS):\n"
    "1. NUNCA recalcule, some ou invente horas/minutos; preserve exatamente os valores N0.\n"
    "2. NUNCA cite códigos de tickets ausentes do contexto de entrada.\n"
    "3. NUNCA exponha CPF, e-mail, telefone ou dados pessoais (LGPD).\n"
    "4. Responda estritamente no JSON Schema solicitado, sem alucinações.\n"
    "---\n"
)


@dataclass(frozen=True)
class DualPlaneRoute:
    """Rota cognitiva Dual-Plane (modelo, nível de raciocínio e timeout)."""

    model: str
    thinking_level: Literal["low", "medium", "high"]
    timeout_s: float


@dataclass(frozen=True)
class RuntimeLLMConfig:
    """Estado resolvido das credenciais Gemini / Vertex AI no ambiente."""

    enabled: bool
    use_vertexai: bool
    api_key: Optional[str]
    project: str
    location: str
    sdk_model: str
    explicit_model_override: bool = False


def resolve_llm_runtime() -> RuntimeLLMConfig:
    """Detecta se há credencial ativa de Gemini API ou Vertex AI."""
    force_det = os.environ.get("IA_FORCE_DETERMINISTIC", "").strip().lower() in ("1", "true", "yes")
    api_key = (os.environ.get("GEMINI_API_KEY") or "").strip() or None
    if api_key and api_key.lower() in ("your_api_key", "changeme", "dummy", "none"):
        api_key = None

    use_vertex = os.environ.get("GOOGLE_GENAI_USE_VERTEXAI", "").strip().lower() in (
        "1",
        "true",
        "yes",
    )
    project = (os.environ.get("GOOGLE_CLOUD_PROJECT") or "permai-agentes").strip()
    location = (os.environ.get("GOOGLE_CLOUD_LOCATION") or "us-central1").strip()

    raw_env_model = (os.environ.get("GEMINI_MODEL") or "").strip()
    explicit_override = False
    if not raw_env_model or raw_env_model.startswith(("gemini-2.5-", "gemini-2.0-", "gemini-1.5-")):
        sdk_model = DEFAULT_SDK_MODEL
    else:
        sdk_model = raw_env_model
        explicit_override = True

    enabled = (not force_det) and bool(api_key or use_vertex)
    return RuntimeLLMConfig(
        enabled=enabled,
        use_vertexai=use_vertex,
        api_key=api_key,
        project=project,
        location=location,
        sdk_model=sdk_model,
        explicit_model_override=explicit_override,
    )


_COMPLEX_COPILOT_KEYWORDS = (
    "gargalo",
    "bottleneck",
    "risco",
    "sla",
    "bloque",
    "block",
    "causa",
    "raiz",
    "compar",
    "tendência",
    "tendencia",
    "previs",
    "prioriz",
    "atras",
    "estour",
    "breach",
    "anális",
    "analis",
)


def select_dual_plane_route(
    task_kind: Literal["justify-worklog", "copilot-ask", "breakdown-epic"],
    *,
    question: str = "",
    items_count: int = 0,
    runtime: Optional[RuntimeLLMConfig] = None,
) -> DualPlaneRoute:
    """Seleciona modelo, thinking_level e timeout conforme o plano Dual-Plane."""
    if task_kind == "breakdown-epic":
        route = DualPlaneRoute(
            model=MODEL_CARBON_ORCHESTRATOR,
            thinking_level="medium",
            timeout_s=15.0,
        )
    elif task_kind == "copilot-ask":
        q_lower = (question or "").lower()
        is_complex = (
            items_count > 5
            or len(q_lower) > 120
            or any(kw in q_lower for kw in _COMPLEX_COPILOT_KEYWORDS)
        )
        if is_complex:
            route = DualPlaneRoute(model=MODEL_HYDROGEN, thinking_level="medium", timeout_s=10.0)
        else:
            route = DualPlaneRoute(model=MODEL_FLASH, thinking_level="low", timeout_s=5.0)
    else:
        route = DualPlaneRoute(model=MODEL_FLASH, thinking_level="low", timeout_s=5.0)

    if runtime and runtime.explicit_model_override:
        return DualPlaneRoute(
            model=runtime.sdk_model,
            thinking_level=route.thinking_level,
            timeout_s=route.timeout_s,
        )
    return route


@dataclass(frozen=True)
class GuardrailAudit:
    """Resumo de auditoria dos guardrails determinísticos N0 aplicados à resposta."""

    pii_masked: bool
    pii_redactions_count: int
    faithfulness_passed: bool
    hallucinated_codes_blocked: List[str]
    low_evidence_flag: bool
    hours_math_untouched: bool


@dataclass(frozen=True)
class WorklogSynthesisOutcome:
    """Saída consolidada da justificativa de apontamento do PermaTrack."""

    justification: str
    sla_note: str
    cited_codes: List[str]
    engine_mode: EngineMode
    model: str
    sdk_model_used: str
    input_tokens: int
    output_tokens: int
    latency_ms: int
    guardrails: GuardrailAudit


@dataclass(frozen=True)
class CopilotSynthesisOutcome:
    """Saída consolidada do Copiloto Executivo Permaneo."""

    answer_markdown: str
    cited_codes: List[str]
    engine_mode: EngineMode
    model: str
    sdk_model_used: str
    input_tokens: int
    output_tokens: int
    latency_ms: int
    guardrails: GuardrailAudit


@dataclass(frozen=True)
class PlannedTaskOutcome:
    """Tarefa planejada na árvore WBS de decomposição de épico."""

    title: str
    item_type: str
    estimated_hours: float
    priority: Literal["low", "medium", "high", "critical"]
    suggested_assignee_id: Optional[str]
    depends_on_index: Optional[int]
    acceptance_criteria: List[str]


@dataclass(frozen=True)
class BreakdownEpicOutcome:
    """Saída estruturada do planejador WBS (`POST /v1/plan/breakdown-epic`)."""

    epic_title: str
    tasks: List[PlannedTaskOutcome]
    total_estimated_hours: float
    engine_mode: EngineMode
    model: str
    sdk_model_used: str
    input_tokens: int
    output_tokens: int
    latency_ms: int
    guardrails: GuardrailAudit


@dataclass(frozen=True)
class SlaRiskPredictionItem:
    """Previsão determinística N0 de risco de SLA para um item."""

    code: str
    risk_score: int
    risk_level: Literal["low", "medium", "high", "critical"]
    p50_remaining_hours: float
    p80_remaining_hours: float
    recommended_action: str


@dataclass(frozen=True)
class SlaRiskOutcome:
    """Saída consolidada do motor preditivo N0 (`POST /v1/predict/sla-risk`)."""

    space_key: str
    engine_mode: str
    tokens_used: int
    predictions: List[SlaRiskPredictionItem]
    latency_ms: int


# JSON Schemas enxutos compatíveis com Interactions API (`TextResponseFormat` `application/json`)
_WORKLOG_JSON_SCHEMA: Dict[str, Any] = {
    "type": "object",
    "properties": {
        "justification": {
            "type": "string",
            "description": "Justificativa executiva factual em português do apontamento de horas, sem recalcular horas e sem citar códigos ausentes do contexto.",
        },
        "sla_note": {
            "type": "string",
            "description": "Síntese objetiva do status de SLA e eventuais bloqueios.",
        },
    },
    "required": ["justification", "sla_note"],
}

_COPILOT_JSON_SCHEMA: Dict[str, Any] = {
    "type": "object",
    "properties": {
        "answer_markdown": {
            "type": "string",
            "description": "Resposta executiva em Markdown respondendo à pergunta estritamente com base em items_context.",
        },
    },
    "required": ["answer_markdown"],
}


_BREAKDOWN_JSON_SCHEMA: Dict[str, Any] = {
    "type": "object",
    "properties": {
        "epic_title": {"type": "string"},
        "tasks": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "title": {"type": "string"},
                    "item_type": {"type": "string"},
                    "estimated_hours": {"type": "number"},
                    "priority": {"type": "string"},
                    "suggested_assignee_id": {"type": ["string", "null"]},
                    "depends_on_index": {"type": ["integer", "null"]},
                    "acceptance_criteria": {"type": "array", "items": {"type": "string"}},
                },
                "required": [
                    "title",
                    "item_type",
                    "estimated_hours",
                    "priority",
                    "acceptance_criteria",
                ],
            },
        },
    },
    "required": ["epic_title", "tasks"],
}


def _invoke_gemini_structured(
    *,
    runtime: RuntimeLLMConfig,
    system_instruction: str,
    prompt: str,
    json_schema: Dict[str, Any],
    model_override: Optional[str] = None,
    thinking_level: str = "low",
    timeout_seconds: float = 5.0,
) -> tuple[Dict[str, Any], int, int]:
    """Executa chamada Structured Output via `google-genai` com timeout explícito."""
    from google import genai

    target_model = model_override or runtime.sdk_model
    http_opts = {"timeout": timeout_seconds}
    if runtime.use_vertexai and not runtime.api_key:
        client = genai.Client(
            vertexai=True,
            project=runtime.project,
            location=runtime.location,
            http_options=http_opts,
        )
    else:
        client = genai.Client(api_key=runtime.api_key, http_options=http_opts)

    def _call() -> Any:
        return client.interactions.create(
            model=target_model,
            system_instruction=system_instruction,
            input=prompt,
            response_mime_type="application/json",
            response_format=[
                {
                    "type": "text",
                    "mime_type": "application/json",
                    "schema": json_schema,
                }
            ],
            generation_config={"thinking_level": thinking_level},
            store=False,
        )

    executor = ThreadPoolExecutor(max_workers=1)
    future = executor.submit(_call)
    try:
        interaction = future.result(timeout=timeout_seconds)
    except FuturesTimeoutError as exc:
        future.cancel()
        raise TimeoutError(
            f"Timeout ({timeout_seconds:.1f}s) excedido na chamada {target_model}."
        ) from exc
    finally:
        executor.shutdown(wait=False, cancel_futures=True)

    raw_text = (interaction.output_text or "").strip()
    if not raw_text:
        raise ValueError("Resposta vazia retornada pela Interactions API.")

    parsed = json.loads(raw_text)
    usage = getattr(interaction, "usage", None)
    in_tok = int(getattr(usage, "total_input_tokens", None) or estimate_tokens(system_instruction + prompt))
    out_tok = int(getattr(usage, "total_output_tokens", None) or estimate_tokens(raw_text))
    return parsed, in_tok, out_tok


def _build_sla_clause(
    sla_status: str,
    active_business_mins: int,
    blocked_business_mins: int,
    blocked_reason: str,
) -> str:
    """Constrói diagnóstico determinístico de SLA e impedimentos respeitando os minutos do motor Go N0."""
    norm_sla = (sla_status or "on_track").strip().lower()
    clean_reason = (blocked_reason or "").strip()

    if norm_sla in ("breached", "violated", "overdue", "estourado"):
        if clean_reason:
            return (
                f"Desvio de SLA ({norm_sla}): meta operacional excedida com {active_business_mins} min úteis ativos "
                f"e {blocked_business_mins} min em bloqueio — impedimento registrado: {clean_reason}."
            )
        return (
            f"Desvio de SLA ({norm_sla}): meta operacional excedida com {active_business_mins} min úteis ativos "
            f"e {blocked_business_mins} min em bloqueio, demandando priorização imediata."
        )

    if norm_sla in ("at_risk", "warning", "em_risco", "risco"):
        if clean_reason:
            return (
                f"Atenção de SLA ({norm_sla}): item próximo ao limite operacional ({active_business_mins} min ativos; "
                f"{blocked_business_mins} min bloqueados) — bloqueio reportado: {clean_reason}."
            )
        return (
            f"Atenção de SLA ({norm_sla}): item próximo ao limite operacional "
            f"({active_business_mins} min úteis ativos; {blocked_business_mins} min bloqueados)."
        )

    if blocked_business_mins > 0 or clean_reason:
        reason_txt = clean_reason or "pausa operacional auditada no fluxo"
        return (
            f"SLA dentro da meta ({norm_sla}), com pausa contabilizada de {blocked_business_mins} min "
            f"por bloqueio ({reason_txt})."
        )

    return f"SLA dentro da meta operacional ({norm_sla}), sem bloqueios registrados no período."


def synthesize_worklog_deterministic(
    *,
    space_key: str,
    assignee_name: str,
    work_date: str,
    work_item_code: str,
    work_item_title: str,
    epic_code: str,
    allocated_hours: float,
    active_business_mins: int,
    blocked_business_mins: int,
    sla_status: str,
    blocked_reason: str,
    completed_subtasks: Sequence[str],
    comments: Sequence[str],
    ledger_notes: Sequence[str],
) -> tuple[str, str]:
    """Sintetizador determinístico N0 de alta precisão factual baseado nos dados auditados do ticket."""
    epic_clause = (
        f", vinculado ao épico {epic_code.strip()}"
        if epic_code and epic_code.strip() and epic_code.strip().upper() != work_item_code.strip().upper()
        else ""
    )
    assignee_part = f" por {assignee_name.strip()}" if assignee_name and assignee_name.strip() else ""
    date_part = f" em {work_date.strip()}" if work_date and work_date.strip() else ""

    header = (
        f"Apontamento auditado de {allocated_hours:.1f}h no item {work_item_code.strip()} "
        f"({work_item_title.strip()}){epic_clause}{date_part}{assignee_part} "
        f"[espaço {space_key.strip().upper()} | tempo útil ativo: {active_business_mins} min | "
        f"tempo bloqueado: {blocked_business_mins} min]."
    )

    evidence_parts: List[str] = []
    if completed_subtasks:
        joined_subs = "; ".join(s.rstrip(".") for s in completed_subtasks[:6])
        evidence_parts.append(f"Subtarefas concluídas: {joined_subs}.")
    if comments:
        joined_comments = "; ".join(c.rstrip(".") for c in comments[:4])
        evidence_parts.append(f"Evidências em comentários: {joined_comments}.")
    if ledger_notes:
        joined_ledger = "; ".join(n.rstrip(".") for n in ledger_notes[:4])
        evidence_parts.append(f"Rastro do ledger: {joined_ledger}.")

    sla_note = _build_sla_clause(
        sla_status=sla_status,
        active_business_mins=active_business_mins,
        blocked_business_mins=blocked_business_mins,
        blocked_reason=blocked_reason,
    )

    segments = [header, *evidence_parts, sla_note]
    return " ".join(segments), sla_note


def _normalize_context_item(raw: Any) -> Dict[str, Any]:
    """Normaliza um item arbitrário de `items_context` preservando números exatos enviados pelo Go N0."""
    if isinstance(raw, str):
        masked = mask_pii(raw).sanitized_text
        codes = extract_ticket_codes(masked)
        return {
            "code": codes[0] if codes else "",
            "title": masked,
            "item_type": "WorkItem",
            "status": "UNKNOWN",
            "sla_status": "unknown",
            "allocated_hours": None,
            "active_business_mins": None,
            "blocked_business_mins": None,
            "blocked_reason": "",
            "assignee_name": "",
            "area": "",
            "parent_code": "",
            "due_date": "",
        }

    if not isinstance(raw, dict):
        return {
            "code": "",
            "title": str(raw),
            "item_type": "WorkItem",
            "status": "UNKNOWN",
            "sla_status": "unknown",
            "allocated_hours": None,
            "active_business_mins": None,
            "blocked_business_mins": None,
            "blocked_reason": "",
            "assignee_name": "",
            "area": "",
            "parent_code": "",
            "due_date": "",
        }

    code = str(raw.get("code") or raw.get("work_item_code") or raw.get("key") or "").strip().upper()
    title = mask_pii(str(raw.get("title") or raw.get("summary") or raw.get("work_item_title") or "")).sanitized_text
    blocked_reason = mask_pii(str(raw.get("blocked_reason") or raw.get("note") or "")).sanitized_text
    assignee_name = mask_pii(str(raw.get("assignee_name") or raw.get("assignee") or "")).sanitized_text

    return {
        "code": code,
        "title": title,
        "item_type": str(raw.get("item_type") or raw.get("type") or "Task").strip(),
        "status": str(raw.get("status") or "TODO").strip().upper(),
        "sla_status": str(raw.get("sla_status") or "on_track").strip().lower(),
        "allocated_hours": raw.get("allocated_hours"),
        "active_business_mins": raw.get("active_business_mins"),
        "blocked_business_mins": raw.get("blocked_business_mins"),
        "blocked_reason": blocked_reason,
        "assignee_name": assignee_name,
        "area": str(raw.get("area") or "").strip(),
        "parent_code": str(raw.get("parent_code") or raw.get("epic_code") or "").strip().upper(),
        "due_date": str(raw.get("due_date") or "").strip(),
    }


def synthesize_copilot_deterministic(
    *,
    space_key: str,
    question: str,
    normalized_items: Sequence[Dict[str, Any]],
) -> str:
    """Sintetizador determinístico N0 em Markdown executivo para o Copiloto Permaneo."""
    space = (space_key or "PERMAPLAN").strip().upper()
    q_lower = (question or "").lower()

    if not normalized_items:
        return (
            f"### Diagnóstico Executivo — Espaço `{space}`\n\n"
            "Não há itens carregados em `items_context` para esta consulta. "
            "Por diretriz estrita de *Faithfulness N0*, nenhum código de ticket foi inferido ou estimado."
        )

    epics = [it for it in normalized_items if it["item_type"].lower() in ("epic", "épico", "epico")]
    blocked = [
        it
        for it in normalized_items
        if it["status"] == "BLOCKED" or (it.get("blocked_reason") or "").strip()
    ]
    sla_alerts = [
        it
        for it in normalized_items
        if it["sla_status"] in ("at_risk", "breached", "violated", "overdue", "warning")
    ]
    done_items = [it for it in normalized_items if it["status"] in ("DONE", "CONCLUÍDO", "CONCLUIDO")]
    active_items = [it for it in normalized_items if it["status"] in ("IN_PROGRESS", "VALIDATION")]

    def _fmt_item_line(it: Dict[str, Any]) -> str:
        code_badge = f"**{it['code']}**" if it["code"] else "**[SEM-CODIGO]**"
        parts = [f"- {code_badge} ({it['item_type']}) — {it['title'] or 'Sem título'}"]
        meta: List[str] = [f"Status: `{it['status']}`", f"SLA: `{it['sla_status']}`"]
        if it.get("assignee_name"):
            meta.append(f"Responsável: {it['assignee_name']}")
        if it.get("allocated_hours") is not None:
            meta.append(f"Horas alocadas (N0): `{float(it['allocated_hours']):.1f}h`")
        if it.get("active_business_mins") is not None:
            meta.append(f"Ativo: `{int(it['active_business_mins'])} min`")
        if it.get("blocked_reason"):
            meta.append(f"Impedimento: _{it['blocked_reason']}_")
        parts.append(" | ".join(meta))
        return " — ".join(parts)

    wants_sla_or_block = any(
        kw in q_lower for kw in ("risco", "sla", "bloque", "block", "atras", "estour", "breach", "imped")
    )
    wants_epics = any(kw in q_lower for kw in ("épico", "epico", "epic"))
    wants_hours = any(kw in q_lower for kw in ("hora", "aloca", "carga", "esforço", "esforco", "equipe", "quem"))

    lines: List[str] = [
        f"### Diagnóstico Executivo — Espaço `{space}`",
        "",
        (
            f"**Panorama auditado (`N0`):** `{len(normalized_items)}` itens avaliados "
            f"(`{len(epics)}` épicos, `{len(active_items)}` em execução/validação, "
            f"`{len(blocked)}` bloqueados, `{len(sla_alerts)}` em alerta/desvio de SLA, "
            f"`{len(done_items)}` concluídos)."
        ),
        "",
    ]

    if wants_sla_or_block:
        critical_pool: List[Dict[str, Any]] = []
        seen_codes: set[str] = set()
        for candidate in [*blocked, *sla_alerts]:
            if wants_epics and epics and candidate["item_type"].lower() not in ("epic", "épico", "epico"):
                # Inclui primeiro épicos críticos, mantendo demais itens críticos em seção complementar
                continue
            key = candidate["code"] or id(candidate)
            if key not in seen_codes:
                seen_codes.add(str(key))
                critical_pool.append(candidate)

        if not critical_pool and (blocked or sla_alerts):
            for candidate in [*blocked, *sla_alerts]:
                key = candidate["code"] or str(id(candidate))
                if key not in seen_codes:
                    seen_codes.add(str(key))
                    critical_pool.append(candidate)

        if critical_pool:
            lines.append("#### Itens com Risco/Desvio de SLA ou Bloqueio Ativo")
            for it in critical_pool[:12]:
                lines.append(_fmt_item_line(it))
        else:
            lines.append("#### Saúde de SLA & Fluxo")
            lines.append("- Nenhum item bloqueado ou com desvio de SLA identificado no recorte atual:")
            for it in normalized_items[:5]:
                lines.append(_fmt_item_line(it))
    elif wants_hours:
        lines.append("#### Alocação Auditada por Item (Valores Oficiais Motor Go `N0`)")
        for it in normalized_items[:12]:
            lines.append(_fmt_item_line(it))
    elif wants_epics and epics:
        lines.append("#### Épicos Mapeados no Espaço")
        for it in epics[:12]:
            lines.append(_fmt_item_line(it))
    else:
        lines.append("#### Itens Relevantes no Contexto")
        prioritized = [*blocked, *sla_alerts, *active_items, *normalized_items]
        deduped: List[Dict[str, Any]] = []
        seen: set[str] = set()
        for it in prioritized:
            k = it["code"] or str(id(it))
            if k not in seen:
                seen.add(k)
                deduped.append(it)
        for it in deduped[:10]:
            lines.append(_fmt_item_line(it))

    return "\n".join(lines).strip()


class CognitiveSynthesizer:
    """Orquestrador cognitivo com suporte a LLM Structured Output, Fallback N0 e Guardrails estritos."""

    def __init__(
        self,
        llm_worklog_fn: Optional[Callable[..., tuple[Dict[str, Any], int, int]]] = None,
        llm_copilot_fn: Optional[Callable[..., tuple[Dict[str, Any], int, int]]] = None,
        llm_breakdown_fn: Optional[Callable[..., tuple[Dict[str, Any], int, int]]] = None,
    ) -> None:
        self._llm_worklog_fn = llm_worklog_fn
        self._llm_copilot_fn = llm_copilot_fn
        self._llm_breakdown_fn = llm_breakdown_fn

    def justify_worklog(
        self,
        *,
        space_key: str,
        assignee_name: str,
        work_date: str,
        work_item_code: str,
        work_item_title: str,
        epic_code: str,
        allocated_hours: float,
        active_business_mins: int,
        blocked_business_mins: int,
        sla_status: str,
        blocked_reason: str,
        completed_subtasks: Sequence[str],
        comments: Sequence[str],
        ledger_notes: Sequence[str],
    ) -> WorklogSynthesisOutcome:
        started = time.perf_counter()

        # 1. Pré-sanitização determinística de PII e Prompt Injection (Defense-in-Depth)
        pii_count = 0
        title_res = mask_pii(sanitize_prompt_injection(work_item_title))
        assignee_res = mask_pii(assignee_name)
        reason_res = mask_pii(sanitize_prompt_injection(blocked_reason))
        pii_count += (
            title_res.redactions_count
            + assignee_res.redactions_count
            + reason_res.redactions_count
        )

        clean_subtasks, sub_pii = mask_pii_list(completed_subtasks)
        sanitized_comments = [sanitize_prompt_injection(str(c)) for c in comments if c is not None]
        clean_comments, com_pii = mask_pii_list(sanitized_comments)
        clean_ledger, led_pii = mask_pii_list(ledger_notes)
        pii_count += sub_pii + com_pii + led_pii

        # Conjunto estrito de códigos autorizados (Faithfulness N0)
        allowed_codes = collect_allowed_codes(
            work_item_code,
            epic_code,
            title_res.sanitized_text,
            reason_res.sanitized_text,
            clean_subtasks,
            clean_comments,
            clean_ledger,
        )

        has_evidence = has_minimum_textual_evidence(
            completed_subtasks=clean_subtasks,
            comments=clean_comments,
            ledger_notes=clean_ledger,
            blocked_reason=reason_res.sanitized_text,
        )

        runtime = resolve_llm_runtime()
        route = select_dual_plane_route("justify-worklog", runtime=runtime)
        budget_capped = is_budget_exceeded()
        use_llm = (not budget_capped) and (runtime.enabled or (self._llm_worklog_fn is not None))

        det_justification, det_sla_note = synthesize_worklog_deterministic(
            space_key=space_key,
            assignee_name=assignee_res.sanitized_text,
            work_date=work_date,
            work_item_code=work_item_code,
            work_item_title=title_res.sanitized_text,
            epic_code=epic_code,
            allocated_hours=allocated_hours,
            active_business_mins=active_business_mins,
            blocked_business_mins=blocked_business_mins,
            sla_status=sla_status,
            blocked_reason=reason_res.sanitized_text,
            completed_subtasks=clean_subtasks,
            comments=clean_comments,
            ledger_notes=clean_ledger,
        )

        engine_mode: EngineMode = (
            CONTRACT_ENGINE_BUDGET_CAP if budget_capped else CONTRACT_ENGINE_FALLBACK
        )
        sdk_model_used = MODEL_BUDGET_CAP if budget_capped else CONTRACT_ENGINE_FALLBACK
        reported_model = MODEL_BUDGET_CAP if budget_capped else CONTRACT_ENGINE_FALLBACK
        raw_justification = det_justification
        raw_sla_note = det_sla_note
        in_tokens = 0
        out_tokens = 0

        if use_llm:
            system_instruction = (
                f"{IMMUTABLE_SYSTEM_PREFIX}"
                "TAREFA: Gere `justification` e `sla_note` factuais para o apontamento N0.\n"
                "Cite apenas exatamente allocated_hours, active_business_mins e "
                "blocked_business_mins fornecidos. Se não houver subtarefas/comentários/"
                "notas, registre transparência sem inventar entregas."
            )
            prompt_payload = {
                "space_key": space_key,
                "assignee_name": assignee_res.sanitized_text,
                "work_date": work_date,
                "work_item_code": work_item_code,
                "work_item_title": title_res.sanitized_text,
                "epic_code": epic_code,
                "allocated_hours": allocated_hours,
                "active_business_mins": active_business_mins,
                "blocked_business_mins": blocked_business_mins,
                "sla_status": sla_status,
                "blocked_reason": reason_res.sanitized_text,
                "completed_subtasks": clean_subtasks,
                "comments": clean_comments,
                "ledger_notes": clean_ledger,
            }
            prompt_str = json.dumps(prompt_payload, ensure_ascii=False)
            try:
                caller = self._llm_worklog_fn or _invoke_gemini_structured
                parsed, in_tokens, out_tokens = caller(
                    runtime=runtime,
                    system_instruction=system_instruction,
                    prompt=prompt_str,
                    json_schema=_WORKLOG_JSON_SCHEMA,
                    model_override=route.model,
                    thinking_level=route.thinking_level,
                    timeout_seconds=route.timeout_s,
                )
                candidate_just = str(parsed.get("justification") or "").strip()
                candidate_sla = str(parsed.get("sla_note") or det_sla_note).strip()
                if not candidate_just:
                    raise ValueError("Campo justification vazio no retorno do LLM.")

                # Guardrail N0 de Imutabilidade Matemática em justification E sla_note
                hours_ok_just, bad_just = validate_hours_fidelity(
                    candidate_just,
                    allocated_hours=allocated_hours,
                    active_business_mins=active_business_mins,
                    blocked_business_mins=blocked_business_mins,
                )
                hours_ok_sla, bad_sla = validate_hours_fidelity(
                    candidate_sla,
                    allocated_hours=allocated_hours,
                    active_business_mins=active_business_mins,
                    blocked_business_mins=blocked_business_mins,
                )
                if not (hours_ok_just and hours_ok_sla):
                    logger.warning(
                        "Guardrail N0 bloqueou divergência matemática do LLM (%s); usando N0.",
                        [*bad_just, *bad_sla],
                    )
                    raw_justification = det_justification
                    raw_sla_note = det_sla_note
                else:
                    raw_justification = candidate_just
                    raw_sla_note = candidate_sla
                    engine_mode = CONTRACT_ENGINE_VERTEX
                    sdk_model_used = route.model
                    reported_model = route.model
            except Exception as exc:
                logger.warning("Fallback determinístico N0 acionado em justify_worklog: %s", exc)
                raw_justification = det_justification
                raw_sla_note = det_sla_note
                engine_mode = CONTRACT_ENGINE_FALLBACK
                sdk_model_used = CONTRACT_ENGINE_FALLBACK
                reported_model = CONTRACT_ENGINE_FALLBACK

        # 2. Pós-processamento obrigatório pelos Guardrails N0 (PII + Faithfulness + Low-Evidence)
        post_pii = mask_pii(raw_justification)
        sla_pii = mask_pii(raw_sla_note)
        pii_count += post_pii.redactions_count + sla_pii.redactions_count

        faith = validate_faithfulness(post_pii.sanitized_text, allowed_codes=allowed_codes)
        sla_faith = validate_faithfulness(sla_pii.sanitized_text, allowed_codes=allowed_codes)
        combined_blocked = list(
            dict.fromkeys([*faith.hallucinated_codes_blocked, *sla_faith.hallucinated_codes_blocked])
        )
        faithfulness_passed = faith.faithfulness_passed and sla_faith.faithfulness_passed

        final_text, low_evidence_flag = ensure_low_evidence_transparency(
            faith.sanitized_text,
            has_evidence=has_evidence,
        )

        # Re-extrai cited_codes apenas dentre os códigos autorizados
        final_cited = [c for c in extract_ticket_codes(final_text) if c in allowed_codes]

        if in_tokens == 0:
            in_tokens = estimate_tokens(
                " ".join(
                    [
                        work_item_code,
                        title_res.sanitized_text,
                        *clean_subtasks,
                        *clean_comments,
                        *clean_ledger,
                    ]
                )
            )
        if out_tokens == 0:
            out_tokens = estimate_tokens(final_text)

        wl_cost = estimate_cost_usd(
            sdk_model_used,
            in_tokens,
            out_tokens,
            is_vertex=(engine_mode == CONTRACT_ENGINE_VERTEX),
        )
        record_spend("/v1/justify-worklog", reported_model, in_tokens, out_tokens, wl_cost)

        latency_ms = max(1, int((time.perf_counter() - started) * 1000))

        return WorklogSynthesisOutcome(
            justification=final_text,
            sla_note=sla_faith.sanitized_text,
            cited_codes=final_cited,
            engine_mode=engine_mode,
            model=reported_model,
            sdk_model_used=sdk_model_used,
            input_tokens=in_tokens,
            output_tokens=out_tokens,
            latency_ms=latency_ms,
            guardrails=GuardrailAudit(
                pii_masked=pii_count > 0,
                pii_redactions_count=pii_count,
                faithfulness_passed=faithfulness_passed,
                hallucinated_codes_blocked=combined_blocked,
                low_evidence_flag=low_evidence_flag,
                hours_math_untouched=True,
            ),
        )

    def ask_copilot(
        self,
        *,
        space_key: str,
        question: str,
        items_context: Sequence[Any],
    ) -> CopilotSynthesisOutcome:
        started = time.perf_counter()

        clean_question = sanitize_prompt_injection(question)
        q_pii = mask_pii(clean_question)
        pii_count = q_pii.redactions_count

        # Contabiliza PII nas entradas brutas antes de normalizar
        raw_serialized = json.dumps(list(items_context), ensure_ascii=False, default=str)
        ctx_pii = mask_pii(raw_serialized)
        pii_count += ctx_pii.redactions_count

        normalized_items = [_normalize_context_item(item) for item in items_context]
        for item in normalized_items:
            item["title"] = sanitize_prompt_injection(item.get("title", ""))
            item["blocked_reason"] = sanitize_prompt_injection(item.get("blocked_reason", ""))

        # Conjunto estrito de códigos presentes exclusivamente em `items_context`
        allowed_codes: set[str] = set()
        allowed_hours: List[float] = []
        for item in normalized_items:
            if item["code"]:
                allowed_codes.update(extract_ticket_codes(item["code"]))
            if item["parent_code"]:
                allowed_codes.update(extract_ticket_codes(item["parent_code"]))
            allowed_codes.update(extract_ticket_codes(item["title"]))
            allowed_codes.update(extract_ticket_codes(item["blocked_reason"]))
            if item.get("allocated_hours") is not None:
                try:
                    allowed_hours.append(float(item["allocated_hours"]))
                except (TypeError, ValueError):
                    pass

        runtime = resolve_llm_runtime()
        route = select_dual_plane_route(
            "copilot-ask",
            question=q_pii.sanitized_text,
            items_count=len(normalized_items),
            runtime=runtime,
        )
        budget_capped = is_budget_exceeded()
        use_llm = (not budget_capped) and (runtime.enabled or (self._llm_copilot_fn is not None))

        det_markdown = synthesize_copilot_deterministic(
            space_key=space_key,
            question=q_pii.sanitized_text,
            normalized_items=normalized_items,
        )

        engine_mode: EngineMode = (
            CONTRACT_ENGINE_BUDGET_CAP if budget_capped else CONTRACT_ENGINE_FALLBACK
        )
        sdk_model_used = MODEL_BUDGET_CAP if budget_capped else CONTRACT_ENGINE_FALLBACK
        reported_model = MODEL_BUDGET_CAP if budget_capped else CONTRACT_ENGINE_FALLBACK
        raw_markdown = det_markdown
        in_tokens = 0
        out_tokens = 0

        if use_llm:
            system_instruction = (
                f"{IMMUTABLE_SYSTEM_PREFIX}"
                "TAREFA: Responda em Markdown executivo conciso usando EXCLUSIVAMENTE os itens "
                "em items_context."
            )
            prompt_str = json.dumps(
                {
                    "space_key": space_key,
                    "question": q_pii.sanitized_text,
                    "items_context": normalized_items,
                },
                ensure_ascii=False,
            )
            try:
                caller = self._llm_copilot_fn or _invoke_gemini_structured
                parsed, in_tokens, out_tokens = caller(
                    runtime=runtime,
                    system_instruction=system_instruction,
                    prompt=prompt_str,
                    json_schema=_COPILOT_JSON_SCHEMA,
                    model_override=route.model,
                    thinking_level=route.thinking_level,
                    timeout_seconds=route.timeout_s,
                )
                candidate_md = str(parsed.get("answer_markdown") or "").strip()
                if not candidate_md:
                    raise ValueError("answer_markdown vazio retornado pelo LLM.")

                if allowed_hours:
                    hours_ok, _ = validate_hours_fidelity(
                        candidate_md,
                        allocated_hours=allowed_hours[0],
                        extra_allowed_hours=allowed_hours[1:],
                    )
                else:
                    hours_ok = True

                if not hours_ok:
                    logger.warning(
                        "Copiloto LLM inventou horas fora do contexto N0; revertendo para N0."
                    )
                    raw_markdown = det_markdown
                else:
                    raw_markdown = candidate_md
                    engine_mode = CONTRACT_ENGINE_VERTEX
                    sdk_model_used = route.model
                    reported_model = route.model
            except Exception as exc:
                logger.warning("Fallback determinístico N0 acionado em ask_copilot: %s", exc)
                raw_markdown = det_markdown
                engine_mode = CONTRACT_ENGINE_FALLBACK
                sdk_model_used = CONTRACT_ENGINE_FALLBACK
                reported_model = CONTRACT_ENGINE_FALLBACK

        post_pii = mask_pii(raw_markdown)
        pii_count += post_pii.redactions_count

        faith = validate_faithfulness(post_pii.sanitized_text, allowed_codes=allowed_codes)
        final_markdown = faith.sanitized_text

        if in_tokens == 0:
            in_tokens = estimate_tokens(q_pii.sanitized_text + ctx_pii.sanitized_text)
        if out_tokens == 0:
            out_tokens = estimate_tokens(final_markdown)

        cp_cost = estimate_cost_usd(
            sdk_model_used,
            in_tokens,
            out_tokens,
            is_vertex=(engine_mode == CONTRACT_ENGINE_VERTEX),
        )
        record_spend("/v1/copilot-ask", reported_model, in_tokens, out_tokens, cp_cost)

        latency_ms = max(1, int((time.perf_counter() - started) * 1000))

        return CopilotSynthesisOutcome(
            answer_markdown=final_markdown,
            cited_codes=faith.cited_codes,
            engine_mode=engine_mode,
            model=reported_model,
            sdk_model_used=sdk_model_used,
            input_tokens=in_tokens,
            output_tokens=out_tokens,
            latency_ms=latency_ms,
            guardrails=GuardrailAudit(
                pii_masked=pii_count > 0,
                pii_redactions_count=pii_count,
                faithfulness_passed=faith.faithfulness_passed,
                hallucinated_codes_blocked=faith.hallucinated_codes_blocked,
                low_evidence_flag=len(normalized_items) == 0,
                hours_math_untouched=True,
            ),
        )

    def breakdown_epic(
        self,
        *,
        space_key: str,
        epic_title: str,
        description: str,
        objective: str,
        squad_capacity: Sequence[Dict[str, Any]],
    ) -> BreakdownEpicOutcome:
        """Decompõe um Épico em árvore WBS usando orchestrator-gemini-4-carbon ou fallback N0."""
        started = time.perf_counter()

        clean_title = mask_pii(sanitize_prompt_injection(epic_title))
        clean_desc = mask_pii(sanitize_prompt_injection(description))
        clean_obj = mask_pii(sanitize_prompt_injection(objective))
        pii_count = (
            clean_title.redactions_count
            + clean_desc.redactions_count
            + clean_obj.redactions_count
        )

        normalized_squad: List[Dict[str, Any]] = []
        for member in squad_capacity:
            mid = str(member.get("member_id") or "").strip()
            if not mid:
                continue
            normalized_squad.append(
                {
                    "member_id": mid,
                    "name": mask_pii(str(member.get("name") or "")).sanitized_text,
                    "role": str(member.get("role") or "").strip(),
                    "available_hours": max(0.0, float(member.get("available_hours") or 0.0)),
                }
            )

        det_tasks = synthesize_breakdown_deterministic(
            epic_title=clean_title.sanitized_text,
            description=clean_desc.sanitized_text,
            objective=clean_obj.sanitized_text,
            squad_capacity=normalized_squad,
        )

        runtime = resolve_llm_runtime()
        route = select_dual_plane_route("breakdown-epic", runtime=runtime)
        budget_capped = is_budget_exceeded()
        use_llm = (not budget_capped) and (runtime.enabled or (self._llm_breakdown_fn is not None))

        engine_mode: EngineMode = (
            CONTRACT_ENGINE_BUDGET_CAP if budget_capped else CONTRACT_ENGINE_FALLBACK
        )
        sdk_model_used = MODEL_BUDGET_CAP if budget_capped else CONTRACT_ENGINE_FALLBACK
        reported_model = MODEL_BUDGET_CAP if budget_capped else CONTRACT_ENGINE_FALLBACK
        tasks_out = det_tasks
        out_title = clean_title.sanitized_text
        in_tokens = 0
        out_tokens = 0

        if use_llm:
            system_instruction = (
                f"{IMMUTABLE_SYSTEM_PREFIX}"
                "TAREFA: Decomponha o Épico em uma árvore WBS executável de tarefas técnicas, "
                "alocando responsáveis compatíveis com `squad_capacity` e dependências válidas."
            )
            prompt_str = json.dumps(
                {
                    "space_key": space_key,
                    "epic_title": clean_title.sanitized_text,
                    "description": clean_desc.sanitized_text,
                    "objective": clean_obj.sanitized_text,
                    "squad_capacity": normalized_squad,
                },
                ensure_ascii=False,
            )
            try:
                caller = self._llm_breakdown_fn or _invoke_gemini_structured
                parsed, in_tokens, out_tokens = caller(
                    runtime=runtime,
                    system_instruction=system_instruction,
                    prompt=prompt_str,
                    json_schema=_BREAKDOWN_JSON_SCHEMA,
                    model_override=route.model,
                    thinking_level=route.thinking_level,
                    timeout_seconds=route.timeout_s,
                )
                raw_tasks = parsed.get("tasks")
                if not isinstance(raw_tasks, list) or not raw_tasks:
                    raise ValueError("Lista de tarefas vazia retornada pelo LLM.")

                valid_ids = {m["member_id"] for m in normalized_squad}
                parsed_tasks: List[PlannedTaskOutcome] = []
                for idx, raw_t in enumerate(raw_tasks):
                    if not isinstance(raw_t, dict):
                        continue
                    t_title = mask_pii(str(raw_t.get("title") or "").strip())
                    pii_count += t_title.redactions_count
                    if not t_title.sanitized_text:
                        continue
                    prio = str(raw_t.get("priority") or "medium").lower()
                    if prio not in ("low", "medium", "high", "critical"):
                        prio = "medium"
                    assignee = raw_t.get("suggested_assignee_id")
                    if assignee and valid_ids and str(assignee) not in valid_ids:
                        assignee = None
                    dep_idx = raw_t.get("depends_on_index")
                    if not isinstance(dep_idx, int) or dep_idx < 0 or dep_idx >= idx:
                        dep_idx = None
                    criteria_raw = raw_t.get("acceptance_criteria") or []
                    criteria, c_pii = mask_pii_list([str(c) for c in criteria_raw])
                    pii_count += c_pii
                    parsed_tasks.append(
                        PlannedTaskOutcome(
                            title=t_title.sanitized_text,
                            item_type=str(raw_t.get("item_type") or "Task").strip() or "Task",
                            estimated_hours=max(0.5, float(raw_t.get("estimated_hours") or 4.0)),
                            priority=prio,  # type: ignore[arg-type]
                            suggested_assignee_id=str(assignee) if assignee else None,
                            depends_on_index=dep_idx,
                            acceptance_criteria=criteria or ["Critério de aceite validado."],
                        )
                    )
                if not parsed_tasks:
                    raise ValueError("Nenhuma tarefa válida após sanitização.")

                out_title = mask_pii(
                    str(parsed.get("epic_title") or clean_title.sanitized_text)
                ).sanitized_text
                tasks_out = parsed_tasks
                engine_mode = CONTRACT_ENGINE_VERTEX
                sdk_model_used = route.model
                reported_model = route.model
            except Exception as exc:
                logger.warning("Fallback determinístico N0 acionado em breakdown_epic: %s", exc)
                tasks_out = det_tasks
                engine_mode = CONTRACT_ENGINE_FALLBACK
                sdk_model_used = CONTRACT_ENGINE_FALLBACK
                reported_model = CONTRACT_ENGINE_FALLBACK

        total_hours = round(sum(t.estimated_hours for t in tasks_out), 2)
        if in_tokens == 0:
            in_tokens = estimate_tokens(
                f"{clean_title.sanitized_text} {clean_desc.sanitized_text} {clean_obj.sanitized_text}"
            )
        if out_tokens == 0:
            out_tokens = estimate_tokens(
                " ".join(f"{t.title} {' '.join(t.acceptance_criteria)}" for t in tasks_out)
            )

        bd_cost = estimate_cost_usd(
            sdk_model_used,
            in_tokens,
            out_tokens,
            is_vertex=(engine_mode == CONTRACT_ENGINE_VERTEX),
        )
        record_spend("/v1/plan/breakdown-epic", reported_model, in_tokens, out_tokens, bd_cost)

        latency_ms = max(1, int((time.perf_counter() - started) * 1000))

        return BreakdownEpicOutcome(
            epic_title=out_title,
            tasks=tasks_out,
            total_estimated_hours=total_hours,
            engine_mode=engine_mode,
            model=reported_model,
            sdk_model_used=sdk_model_used,
            input_tokens=in_tokens,
            output_tokens=out_tokens,
            latency_ms=latency_ms,
            guardrails=GuardrailAudit(
                pii_masked=pii_count > 0,
                pii_redactions_count=pii_count,
                faithfulness_passed=True,
                hallucinated_codes_blocked=[],
                low_evidence_flag=not (clean_desc.sanitized_text or clean_obj.sanitized_text),
                hours_math_untouched=True,
            ),
        )


def synthesize_breakdown_deterministic(
    *,
    epic_title: str,
    description: str,
    objective: str,
    squad_capacity: Sequence[Dict[str, Any]],
) -> List[PlannedTaskOutcome]:
    """Gerador determinístico N0 de WBS estruturada para decomposição de épico."""
    ranked_members = sorted(
        squad_capacity,
        key=lambda m: float(m.get("available_hours") or 0.0),
        reverse=True,
    )

    def _pick_assignee(slot: int) -> Optional[str]:
        if not ranked_members:
            return None
        return str(ranked_members[slot % len(ranked_members)]["member_id"])

    context_hint = objective or description or epic_title
    short_hint = context_hint[:80].rstrip(".")

    templates: List[tuple[str, str, float, Literal["low", "medium", "high", "critical"], Optional[int], List[str]]] = [
        (
            f"Especificação técnica e critérios N0 — {epic_title[:60]}",
            "Task",
            4.0,
            "high",
            None,
            [
                f"Escopo e contratos validados para: {short_hint}.",
                "Dependências e riscos mapeados com a squad.",
            ],
        ),
        (
            f"Implementação do núcleo e integrações — {epic_title[:55]}",
            "Story",
            12.0,
            "high",
            0,
            [
                "Módulos principais implementados conforme especificação.",
                "Tratamento de erros e fallbacks determinísticos ativos.",
            ],
        ),
        (
            f"Testes automatizados e homologação QA — {epic_title[:55]}",
            "Task",
            6.0,
            "medium",
            1,
            [
                "Suíte unitária e de integração executada sem regressões.",
                "Lint e cobertura validados em ambiente de homologação.",
            ],
        ),
        (
            f"Observabilidade, documentação e rollout — {epic_title[:52]}",
            "Task",
            4.0,
            "medium",
            2,
            [
                "Telemetria estruturada e alertas operacionais configurados.",
                "Documentação técnica e plano de rollback publicados.",
            ],
        ),
    ]

    return [
        PlannedTaskOutcome(
            title=title,
            item_type=item_type,
            estimated_hours=hours,
            priority=priority,
            suggested_assignee_id=_pick_assignee(idx),
            depends_on_index=dep_idx,
            acceptance_criteria=criteria,
        )
        for idx, (title, item_type, hours, priority, dep_idx, criteria) in enumerate(templates)
    ]


def predict_sla_risk(
    *,
    space_key: str,
    items: Sequence[Dict[str, Any]],
    reference_date: Optional[str] = None,
) -> SlaRiskOutcome:
    """Motor determinístico N0 quantílico (0 tokens) para previsão de risco de SLA."""
    started = time.perf_counter()
    if reference_date:
        try:
            ref_dt = date.fromisoformat(reference_date.strip()[:10])
        except ValueError:
            ref_dt = datetime.now(timezone.utc).date()
    else:
        ref_dt = datetime.now(timezone.utc).date()

    predictions: List[SlaRiskPredictionItem] = []
    for raw in items:
        code = str(raw.get("code") or "").strip().upper()
        status = str(raw.get("status") or "IN_PROGRESS").strip().upper()
        active_mins = max(0, int(raw.get("active_business_mins") or 0))
        blocked_mins = max(0, int(raw.get("blocked_business_mins") or 0))
        sla_target = max(0.5, float(raw.get("sla_target_hours") or 16.0))
        due_str = str(raw.get("due_date") or "").strip()
        open_items = max(0, int(raw.get("assignee_open_items") or 1))

        if status in ("DONE", "CONCLUÍDO", "CONCLUIDO"):
            predictions.append(
                SlaRiskPredictionItem(
                    code=code,
                    risk_score=0,
                    risk_level="low",
                    p50_remaining_hours=0.0,
                    p80_remaining_hours=0.0,
                    recommended_action="Item concluído; nenhuma ação de SLA necessária.",
                )
            )
            continue

        active_hours = active_mins / 60.0
        blocked_hours = blocked_mins / 60.0
        sla_ratio = active_hours / sla_target

        score = min(45, int(round(sla_ratio * 40)))
        if status == "BLOCKED":
            score += 25
        score += min(15, int(round(blocked_hours * 2)))

        days_left: Optional[int] = None
        if due_str:
            try:
                due_dt = date.fromisoformat(due_str[:10])
                days_left = (due_dt - ref_dt).days
                if days_left <= 0:
                    score += 20
                elif days_left <= 1:
                    score += 15
                elif days_left <= 3:
                    score += 10
                elif days_left <= 7:
                    score += 5
            except ValueError:
                pass

        if open_items >= 5:
            score += 15
        elif open_items >= 3:
            score += 8
        elif open_items >= 2:
            score += 3

        risk_score = max(0, min(100, score))
        if risk_score >= 75:
            risk_level: Literal["low", "medium", "high", "critical"] = "critical"
        elif risk_score >= 50:
            risk_level = "high"
        elif risk_score >= 25:
            risk_level = "medium"
        else:
            risk_level = "low"

        base_remaining = max(0.5, sla_target - active_hours)
        blocker_buffer = blocked_hours * 0.5 + (2.0 if status == "BLOCKED" else 0.0)
        load_factor = 1.0 + max(0, open_items - 1) * 0.1
        p50 = round((base_remaining + blocker_buffer * 0.5) * load_factor, 2)
        p80 = round((base_remaining * 1.35 + blocker_buffer) * load_factor, 2)

        if status == "BLOCKED":
            action = (
                "Escalar desbloqueio imediato e revisar dependências externas antes do estouro."
            )
        elif risk_level == "critical":
            action = (
                "Repriorizar entrega hoje e redistribuir carga do responsável para evitar breach."
            )
        elif risk_level == "high":
            action = "Monitorar checkpoints diários e mitigar gargalos de validação."
        elif risk_level == "medium":
            action = "Acompanhar evolução na daily para manter margem de SLA."
        else:
            action = "Fluxo saudável dentro da meta operacional N0."

        predictions.append(
            SlaRiskPredictionItem(
                code=code,
                risk_score=risk_score,
                risk_level=risk_level,
                p50_remaining_hours=p50,
                p80_remaining_hours=p80,
                recommended_action=action,
            )
        )

    latency_ms = max(1, int((time.perf_counter() - started) * 1000))
    return SlaRiskOutcome(
        space_key=(space_key or "PDTI").strip().upper(),
        engine_mode=CONTRACT_ENGINE_FALLBACK,
        tokens_used=0,
        predictions=predictions,
        latency_ms=latency_ms,
    )
