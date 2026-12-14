"""API FastAPI do microsserviço cognitivo `ia-permatrack` (Porta `8090`).

Rotas oficiais conforme `docs/CONTRACT.md`:
- `GET /v1/health` (e alias `GET /health`)
- `POST /v1/justify-worklog`
- `POST /v1/copilot-ask`
- `POST /v1/telemetry/feedback` (apoio à malha de feedback `permai-agentes.agent_telemetria.feedback`)
"""

from __future__ import annotations

import os
from typing import Any, Dict, List, Literal, Optional

import uvicorn
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, ConfigDict, Field, field_validator

from . import __version__
from .synthesizer import (
    CONTRACT_ENGINE_FALLBACK,
    CONTRACT_ENGINE_VERTEX,
    CognitiveSynthesizer,
    EngineMode,
    resolve_llm_runtime,
)
from .telemetry import (
    AGENT_NAME_DEFAULT,
    AGENT_VERSION_DEFAULT,
    TelemetryWriter,
)
from .workspace_directory import fetch_corporate_directory


def _coerce_string_list(value: Any) -> List[str]:
    """Normaliza listas heterogêneas (strings, objetos de subtarefa/comentário/ledger ou None) em `List[str]`."""
    if value is None:
        return []
    if isinstance(value, str):
        stripped = value.strip()
        return [stripped] if stripped else []
    if not isinstance(value, (list, tuple, set)):
        return [str(value).strip()] if str(value).strip() else []

    normalized: List[str] = []
    for item in value:
        if item is None:
            continue
        if isinstance(item, str):
            txt = item.strip()
            if txt:
                normalized.append(txt)
        elif isinstance(item, dict):
            code = str(item.get("code") or item.get("key") or "").strip()
            body = str(
                item.get("title")
                or item.get("summary")
                or item.get("body")
                or item.get("note")
                or item.get("text")
                or ""
            ).strip()
            combined = f"{code} - {body}" if (code and body) else (code or body)
            if combined:
                normalized.append(combined)
        else:
            txt = str(item).strip()
            if txt:
                normalized.append(txt)
    return normalized


class GuardrailAuditPayload(BaseModel):
    """Metadados auditáveis dos guardrails determinísticos N0 executados."""

    pii_masked: bool
    pii_redactions_count: int
    faithfulness_passed: bool
    hallucinated_codes_blocked: List[str]
    low_evidence_flag: bool
    hours_math_untouched: bool


class JustifyWorklogRequest(BaseModel):
    """Payload de entrada de `POST /v1/justify-worklog` enviado pelo motor Go `N0`."""

    model_config = ConfigDict(extra="ignore", populate_by_name=True)

    space_key: str = Field(default="PDTI", min_length=1)
    assignee_name: str = Field(default="")
    work_date: str = Field(default="")
    work_item_code: str = Field(..., min_length=1)
    work_item_title: str = Field(default="")
    epic_code: str = Field(default="")
    allocated_hours: float = Field(..., ge=0.0)
    active_business_mins: int = Field(default=0, ge=0)
    blocked_business_mins: int = Field(default=0, ge=0)
    sla_status: str = Field(default="on_track")
    blocked_reason: str = Field(default="")
    completed_subtasks: List[str] = Field(default_factory=list)
    comments: List[str] = Field(default_factory=list)
    ledger_notes: List[str] = Field(default_factory=list)

    @field_validator("epic_code", "blocked_reason", "assignee_name", "work_date", "work_item_title", mode="before")
    @classmethod
    def _none_to_empty_str(cls, val: Any) -> str:
        return "" if val is None else str(val)

    @field_validator("sla_status", mode="before")
    @classmethod
    def _default_sla_status(cls, val: Any) -> str:
        return "on_track" if not val else str(val)

    @field_validator("completed_subtasks", "comments", "ledger_notes", mode="before")
    @classmethod
    def _normalize_lists(cls, val: Any) -> List[str]:
        return _coerce_string_list(val)


class JustifyWorklogResponse(BaseModel):
    """Resposta contratual de `POST /v1/justify-worklog`."""

    justification: str
    ai_justification: str
    sla_note: str
    work_item_code: str
    allocated_hours: float
    active_business_mins: int
    blocked_business_mins: int
    sla_status: str
    cited_codes: List[str]
    engine_mode: EngineMode
    model: str
    interacao_id: str
    latency_ms: int
    guardrails: GuardrailAuditPayload


class CopilotAskRequest(BaseModel):
    """Payload de entrada de `POST /v1/copilot-ask` conforme `docs/CONTRACT.md`."""

    model_config = ConfigDict(extra="ignore")

    space_key: str = Field(default="PDTI", min_length=1)
    question: str = Field(..., min_length=1)
    items_context: List[Any] = Field(default_factory=list)

    @field_validator("items_context", mode="before")
    @classmethod
    def _none_to_empty_items(cls, val: Any) -> List[Any]:
        if val is None:
            return []
        if isinstance(val, list):
            return val
        return [val]


class CopilotAskResponse(BaseModel):
    """Resposta contratual de `POST /v1/copilot-ask` conforme `docs/CONTRACT.md`."""

    answer_markdown: str
    cited_codes: List[str]
    model: str
    latency_ms: int
    engine_mode: EngineMode
    interacao_id: str
    guardrails: GuardrailAuditPayload


class TelemetryFeedbackRequest(BaseModel):
    """Payload para gravação de feedback auditável em `permai-agentes.agent_telemetria.feedback`."""

    model_config = ConfigDict(extra="ignore")

    interacao_id: str = Field(..., min_length=1)
    verdict: Literal[
        "confirmed_by_user",
        "approved_by_manager",
        "edited",
        "thumbs_up",
        "thumbs_down",
    ] = "confirmed_by_user"
    rating: int = Field(default=5, ge=1, le=5)
    reviewer: str = Field(default="system")
    comment: str = Field(default="")


def create_app(
    *,
    synthesizer: Optional[CognitiveSynthesizer] = None,
    telemetry_writer: Optional[TelemetryWriter] = None,
) -> FastAPI:
    """Factory do aplicativo FastAPI permitindo injeção determinística em testes."""
    cog = synthesizer or CognitiveSynthesizer()
    telemetry = telemetry_writer or TelemetryWriter()

    application = FastAPI(
        title="ia-permatrack",
        description="Agente Cognitivo PermaTrack + Copiloto Permaneo com Guardrails Determinísticos N0",
        version=__version__,
    )

    application.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @application.get("/v1/health")
    @application.get("/health", include_in_schema=False)
    def get_health() -> Dict[str, Any]:
        runtime = resolve_llm_runtime()
        mode: EngineMode = CONTRACT_ENGINE_VERTEX if runtime.enabled else CONTRACT_ENGINE_FALLBACK
        return {
            "ok": True,
            "status": "ok",
            "service": "ia-permatrack",
            "agent_name": AGENT_NAME_DEFAULT,
            "versao_agente": AGENT_VERSION_DEFAULT,
            "port": int(os.environ.get("PORT", "8090")),
            "engine_mode": mode,
            "llm_configured": runtime.enabled,
            "model": runtime.contract_model if runtime.enabled else CONTRACT_ENGINE_FALLBACK,
            "sdk_model": runtime.sdk_model,
            "telemetry_dataset": f"{telemetry.project_id}.{telemetry.dataset_id}",
        }

    @application.post("/v1/justify-worklog", response_model=JustifyWorklogResponse)
    def post_justify_worklog(req: JustifyWorklogRequest) -> JustifyWorklogResponse:
        outcome = cog.justify_worklog(
            space_key=req.space_key,
            assignee_name=req.assignee_name,
            work_date=req.work_date,
            work_item_code=req.work_item_code,
            work_item_title=req.work_item_title,
            epic_code=req.epic_code,
            allocated_hours=req.allocated_hours,
            active_business_mins=req.active_business_mins,
            blocked_business_mins=req.blocked_business_mins,
            sla_status=req.sla_status,
            blocked_reason=req.blocked_reason,
            completed_subtasks=req.completed_subtasks,
            comments=req.comments,
            ledger_notes=req.ledger_notes,
        )

        record = telemetry.record_interaction(
            endpoint="/v1/justify-worklog",
            space_key=req.space_key,
            subject_key=f"{req.work_item_code}|{req.work_date}|{req.assignee_name}",
            request_payload_for_hash={
                "space_key": req.space_key,
                "work_date": req.work_date,
                "work_item_code": req.work_item_code,
                "allocated_hours": req.allocated_hours,
                "active_business_mins": req.active_business_mins,
                "blocked_business_mins": req.blocked_business_mins,
                "sla_status": req.sla_status,
                "subtasks_count": len(req.completed_subtasks),
                "comments_count": len(req.comments),
                "ledger_count": len(req.ledger_notes),
            },
            engine_mode=outcome.engine_mode,
            modelo=outcome.sdk_model_used,
            input_tokens=outcome.input_tokens,
            output_tokens=outcome.output_tokens,
            latency_ms=outcome.latency_ms,
            work_item_code=req.work_item_code,
            status="success" if outcome.engine_mode == CONTRACT_ENGINE_VERTEX else "fallback_n0",
            pii_masked=outcome.guardrails.pii_masked,
            faithfulness_passed=outcome.guardrails.faithfulness_passed,
            hallucinated_codes_blocked=outcome.guardrails.hallucinated_codes_blocked,
            low_evidence_flag=outcome.guardrails.low_evidence_flag,
            metadata={
                "allocated_hours": req.allocated_hours,
                "sla_status": req.sla_status,
                "cited_codes": outcome.cited_codes,
            },
        )

        return JustifyWorklogResponse(
            justification=outcome.justification,
            ai_justification=outcome.justification,
            sla_note=outcome.sla_note,
            work_item_code=req.work_item_code,
            allocated_hours=req.allocated_hours,
            active_business_mins=req.active_business_mins,
            blocked_business_mins=req.blocked_business_mins,
            sla_status=req.sla_status,
            cited_codes=outcome.cited_codes,
            engine_mode=outcome.engine_mode,
            model=outcome.model,
            interacao_id=record.interacao_id,
            latency_ms=outcome.latency_ms,
            guardrails=GuardrailAuditPayload(
                pii_masked=outcome.guardrails.pii_masked,
                pii_redactions_count=outcome.guardrails.pii_redactions_count,
                faithfulness_passed=outcome.guardrails.faithfulness_passed,
                hallucinated_codes_blocked=outcome.guardrails.hallucinated_codes_blocked,
                low_evidence_flag=outcome.guardrails.low_evidence_flag,
                hours_math_untouched=outcome.guardrails.hours_math_untouched,
            ),
        )

    @application.post("/v1/copilot-ask", response_model=CopilotAskResponse)
    def post_copilot_ask(req: CopilotAskRequest) -> CopilotAskResponse:
        outcome = cog.ask_copilot(
            space_key=req.space_key,
            question=req.question,
            items_context=req.items_context,
        )

        record = telemetry.record_interaction(
            endpoint="/v1/copilot-ask",
            space_key=req.space_key,
            subject_key=req.question[:120],
            request_payload_for_hash={
                "space_key": req.space_key,
                "question": req.question,
                "items_count": len(req.items_context),
            },
            engine_mode=outcome.engine_mode,
            modelo=outcome.sdk_model_used,
            input_tokens=outcome.input_tokens,
            output_tokens=outcome.output_tokens,
            latency_ms=outcome.latency_ms,
            status="success" if outcome.engine_mode == CONTRACT_ENGINE_VERTEX else "fallback_n0",
            pii_masked=outcome.guardrails.pii_masked,
            faithfulness_passed=outcome.guardrails.faithfulness_passed,
            hallucinated_codes_blocked=outcome.guardrails.hallucinated_codes_blocked,
            low_evidence_flag=outcome.guardrails.low_evidence_flag,
            metadata={
                "items_context_count": len(req.items_context),
                "cited_codes": outcome.cited_codes,
            },
        )

        return CopilotAskResponse(
            answer_markdown=outcome.answer_markdown,
            cited_codes=outcome.cited_codes,
            model=outcome.model,
            latency_ms=outcome.latency_ms,
            engine_mode=outcome.engine_mode,
            interacao_id=record.interacao_id,
            guardrails=GuardrailAuditPayload(
                pii_masked=outcome.guardrails.pii_masked,
                pii_redactions_count=outcome.guardrails.pii_redactions_count,
                faithfulness_passed=outcome.guardrails.faithfulness_passed,
                hallucinated_codes_blocked=outcome.guardrails.hallucinated_codes_blocked,
                low_evidence_flag=outcome.guardrails.low_evidence_flag,
                hours_math_untouched=outcome.guardrails.hours_math_untouched,
            ),
        )

    @application.post("/v1/telemetry/feedback")
    def post_telemetry_feedback(req: TelemetryFeedbackRequest) -> Dict[str, Any]:
        fb = telemetry.record_feedback(
            interacao_id=req.interacao_id,
            verdict=req.verdict,
            rating=req.rating,
            reviewer=req.reviewer,
            comment=req.comment,
        )
        return {
            "ok": True,
            "feedback_id": fb.feedback_id,
            "interacao_id": fb.interacao_id,
            "verdict": fb.verdict,
        }

    @application.post("/v1/workspace/directory")
    def post_workspace_directory() -> Dict[str, Any]:
        try:
            return fetch_corporate_directory()
        except Exception as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc

    return application


app = create_app()


if __name__ == "__main__":  # pragma: no cover
    port = int(os.environ.get("PORT", "8090"))
    uvicorn.run("app.main:app", host="0.0.0.0", port=port, reload=False)
