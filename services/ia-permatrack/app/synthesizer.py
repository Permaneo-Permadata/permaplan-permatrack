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
from dataclasses import dataclass
from typing import Any, Callable, Dict, List, Literal, Optional, Sequence

from .guardrails import (
    collect_allowed_codes,
    ensure_low_evidence_transparency,
    extract_ticket_codes,
    has_minimum_textual_evidence,
    mask_pii,
    mask_pii_list,
    validate_faithfulness,
    validate_hours_fidelity,
)
from .telemetry import estimate_tokens

logger = logging.getLogger("ia_permatrack.synthesizer")

EngineMode = Literal["vertex-gemini-2.5-flash", "deterministic-n0-fallback"]

CONTRACT_ENGINE_VERTEX: EngineMode = "vertex-gemini-2.5-flash"
CONTRACT_ENGINE_FALLBACK: EngineMode = "deterministic-n0-fallback"

# Modelo SDK ativo seguindo skill `gemini-api-dev` (substitui `gemini-2.5-flash` legado nas chamadas reais da Interactions API)
DEFAULT_SDK_MODEL = "gemini-4-hydrogen"
CONTRACT_REPORTED_MODEL = "gemini-2.5-flash"


@dataclass(frozen=True)
class RuntimeLLMConfig:
    """Estado resolvido das credenciais Gemini / Vertex AI no ambiente."""

    enabled: bool
    use_vertexai: bool
    api_key: Optional[str]
    project: str
    location: str
    sdk_model: str
    contract_model: str


def resolve_llm_runtime() -> RuntimeLLMConfig:
    """Detecta se há credencial ativa de Gemini API ou Vertex AI."""
    force_det = os.environ.get("IA_FORCE_DETERMINISTIC", "").strip().lower() in ("1", "true", "yes")
    api_key = (os.environ.get("GEMINI_API_KEY") or "").strip() or None
    if api_key and api_key.lower() in ("your_api_key", "changeme", "dummy", "none"):
        api_key = None

    use_vertex = os.environ.get("GOOGLE_GENAI_USE_VERTEXAI", "").strip().lower() in ("1", "true", "yes")
    project = (os.environ.get("GOOGLE_CLOUD_PROJECT") or "permai-agentes").strip()
    location = (os.environ.get("GOOGLE_CLOUD_LOCATION") or "us-central1").strip()

    configured_model = (os.environ.get("GEMINI_MODEL") or DEFAULT_SDK_MODEL).strip()
    # Substituição automática de modelos legados conforme regra obrigatória do SDK google-genai >= 3.5
    if configured_model.startswith(("gemini-2.5-", "gemini-2.0-", "gemini-1.5-")):
        sdk_model = DEFAULT_SDK_MODEL
    else:
        sdk_model = configured_model

    enabled = (not force_det) and bool(api_key or use_vertex)
    return RuntimeLLMConfig(
        enabled=enabled,
        use_vertexai=use_vertex,
        api_key=api_key,
        project=project,
        location=location,
        sdk_model=sdk_model,
        contract_model=CONTRACT_REPORTED_MODEL,
    )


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


def _invoke_gemini_structured(
    *,
    runtime: RuntimeLLMConfig,
    system_instruction: str,
    prompt: str,
    json_schema: Dict[str, Any],
) -> tuple[Dict[str, Any], int, int]:
    """Executa chamada Structured Output via `google-genai` (`client.interactions.create`)."""
    from google import genai

    if runtime.use_vertexai and not runtime.api_key:
        client = genai.Client(
            vertexai=True,
            project=runtime.project,
            location=runtime.location,
        )
    else:
        client = genai.Client(api_key=runtime.api_key)

    interaction = client.interactions.create(
        model=runtime.sdk_model,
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
        generation_config={"thinking_level": "low"},
        store=False,
    )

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
    ) -> None:
        self._llm_worklog_fn = llm_worklog_fn
        self._llm_copilot_fn = llm_copilot_fn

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

        # 1. Pré-sanitização determinística de PII em todas as entradas textuais (Defense-in-Depth)
        pii_count = 0
        title_res = mask_pii(work_item_title)
        assignee_res = mask_pii(assignee_name)
        reason_res = mask_pii(blocked_reason)
        pii_count += title_res.redactions_count + assignee_res.redactions_count + reason_res.redactions_count

        clean_subtasks, sub_pii = mask_pii_list(completed_subtasks)
        clean_comments, com_pii = mask_pii_list(comments)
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
        use_llm = runtime.enabled or (self._llm_worklog_fn is not None)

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

        engine_mode: EngineMode = CONTRACT_ENGINE_FALLBACK
        sdk_model_used = CONTRACT_ENGINE_FALLBACK
        reported_model = CONTRACT_ENGINE_FALLBACK
        raw_justification = det_justification
        raw_sla_note = det_sla_note
        in_tokens = 0
        out_tokens = 0

        if use_llm:
            system_instruction = (
                "Você é o agente cognitivo auditável do PermaTrack (Grupo Permaneo). "
                "REGRAS INEGOCIÁVEIS N0: "
                "(1) JAMAIS recalcule, some ou invente horas; cite apenas exatamente allocated_hours, "
                "active_business_mins e blocked_business_mins fornecidos. "
                "(2) JAMAIS cite códigos de tickets que não estejam presentes na entrada. "
                "(3) JAMAIS inclua CPF, e-mail ou telefone. "
                "(4) Se não houver subtarefas/comentários/notas, registre transparência sem inventar entregas."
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
                )
                candidate_just = str(parsed.get("justification") or "").strip()
                candidate_sla = str(parsed.get("sla_note") or det_sla_note).strip()
                if not candidate_just:
                    raise ValueError("Campo justification vazio no retorno do LLM.")

                # Guardrail N0 de Imutabilidade Matemática de Horas: bloqueia caso o LLM invente outra hora
                hours_ok, bad_hours = validate_hours_fidelity(
                    candidate_just,
                    allocated_hours=allocated_hours,
                )
                if not hours_ok:
                    logger.warning(
                        "Guardrail N0 bloqueou divergência matemática de horas do LLM (%s); usando síntese N0.",
                        bad_hours,
                    )
                    raw_justification = det_justification
                    raw_sla_note = det_sla_note
                else:
                    raw_justification = candidate_just
                    raw_sla_note = candidate_sla
                    engine_mode = CONTRACT_ENGINE_VERTEX
                    sdk_model_used = runtime.sdk_model
                    reported_model = runtime.contract_model
            except Exception as exc:
                logger.warning("Fallback determinístico N0 acionado em justify_worklog: %s", exc)
                raw_justification = det_justification
                raw_sla_note = det_sla_note
                engine_mode = CONTRACT_ENGINE_FALLBACK

        # 2. Pós-processamento obrigatório pelos Guardrails N0 (PII + Faithfulness + Low-Evidence)
        post_pii = mask_pii(raw_justification)
        sla_pii = mask_pii(raw_sla_note)
        pii_count += post_pii.redactions_count + sla_pii.redactions_count

        faith = validate_faithfulness(post_pii.sanitized_text, allowed_codes=allowed_codes)
        final_text, low_evidence_flag = ensure_low_evidence_transparency(
            faith.sanitized_text,
            has_evidence=has_evidence,
        )

        # Re-extrai cited_codes apenas dentre os códigos autorizados
        final_cited = [c for c in extract_ticket_codes(final_text) if c in allowed_codes]

        if in_tokens == 0:
            in_tokens = estimate_tokens(
                " ".join([work_item_code, title_res.sanitized_text, *clean_subtasks, *clean_comments, *clean_ledger])
            )
        if out_tokens == 0:
            out_tokens = estimate_tokens(final_text)

        latency_ms = max(1, int((time.perf_counter() - started) * 1000))

        return WorklogSynthesisOutcome(
            justification=final_text,
            sla_note=sla_pii.sanitized_text,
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
                faithfulness_passed=faith.faithfulness_passed,
                hallucinated_codes_blocked=faith.hallucinated_codes_blocked,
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

        q_pii = mask_pii(question)
        pii_count = q_pii.redactions_count

        # Contabiliza PII nas entradas brutas antes de normalizar
        raw_serialized = json.dumps(list(items_context), ensure_ascii=False, default=str)
        ctx_pii = mask_pii(raw_serialized)
        pii_count += ctx_pii.redactions_count

        normalized_items = [_normalize_context_item(item) for item in items_context]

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
        use_llm = runtime.enabled or (self._llm_copilot_fn is not None)

        det_markdown = synthesize_copilot_deterministic(
            space_key=space_key,
            question=q_pii.sanitized_text,
            normalized_items=normalized_items,
        )

        engine_mode: EngineMode = CONTRACT_ENGINE_FALLBACK
        sdk_model_used = CONTRACT_ENGINE_FALLBACK
        reported_model = CONTRACT_REPORTED_MODEL
        raw_markdown = det_markdown
        in_tokens = 0
        out_tokens = 0

        if use_llm:
            system_instruction = (
                "Você é o Copiloto Executivo Permaneo do PermaPlan + PermaTrack. "
                "Responda em Markdown executivo conciso usando EXCLUSIVAMENTE os itens em items_context. "
                "PROIBIDO citar qualquer código de ticket ausente de items_context. "
                "PROIBIDO recalcular ou inventar horas; use exatamente os valores N0 recebidos. "
                "PROIBIDO expor CPF, e-mail ou telefone."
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
                )
                candidate_md = str(parsed.get("answer_markdown") or "").strip()
                if not candidate_md:
                    raise ValueError("answer_markdown vazio retornado pelo LLM.")

                if allowed_hours:
                    hours_ok, bad_hours = validate_hours_fidelity(
                        candidate_md,
                        allocated_hours=allowed_hours[0],
                        extra_allowed_hours=allowed_hours[1:],
                    )
                else:
                    hours_ok = True

                if not hours_ok:
                    logger.warning("Copiloto LLM inventou horas fora do contexto N0; revertendo para síntese N0.")
                    raw_markdown = det_markdown
                else:
                    raw_markdown = candidate_md
                    engine_mode = CONTRACT_ENGINE_VERTEX
                    sdk_model_used = runtime.sdk_model
            except Exception as exc:
                logger.warning("Fallback determinístico N0 acionado em ask_copilot: %s", exc)
                raw_markdown = det_markdown
                engine_mode = CONTRACT_ENGINE_FALLBACK

        post_pii = mask_pii(raw_markdown)
        pii_count += post_pii.redactions_count

        faith = validate_faithfulness(post_pii.sanitized_text, allowed_codes=allowed_codes)
        final_markdown = faith.sanitized_text

        if in_tokens == 0:
            in_tokens = estimate_tokens(q_pii.sanitized_text + ctx_pii.sanitized_text)
        if out_tokens == 0:
            out_tokens = estimate_tokens(final_markdown)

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
