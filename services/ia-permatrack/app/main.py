"""API FastAPI do microsserviço cognitivo `ia-permatrack` (Porta `8090`).

Rotas oficiais conforme `docs/CONTRACT.md`:
- `GET /v1/health` (e alias `GET /health`)
- `POST /v1/justify-worklog`
- `POST /v1/copilot-ask`
- `POST /v1/telemetry/feedback` (apoio à malha de feedback `permai-agentes.agent_telemetria.feedback`)
"""

from __future__ import annotations

import asyncio
import os
import time
from typing import Any, Callable, Dict, List, Literal, Optional

import uvicorn
from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, ConfigDict, Field, field_validator

from . import __version__
from .finops import get_finops_status, update_finops_config
from .harn_engine import (
    ActionType,
    HarnEngineMode,
    run_copilot_actions,
    run_plan_card,
)
from .synthesizer import (
    CONTRACT_ENGINE_FALLBACK,
    CONTRACT_ENGINE_VERTEX,
    CognitiveSynthesizer,
    EngineMode,
    predict_sla_risk,
    resolve_llm_runtime,
)
from .telemetry import (
    AGENT_NAME_DEFAULT,
    AGENT_VERSION_DEFAULT,
    TelemetryWriter,
    otel_span,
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


class JustifyWorklogsBatchRequest(BaseModel):
    """Payload de entrada de `POST /v1/justify-worklogs-batch`."""

    model_config = ConfigDict(extra="ignore")

    items: List[JustifyWorklogRequest] = Field(default_factory=list)


class JustifyWorklogsBatchResponse(BaseModel):
    """Resposta consolidada de `POST /v1/justify-worklogs-batch`."""

    results: List[JustifyWorklogResponse]
    total: int
    succeeded: int
    fallback_count: int
    latency_ms: int


class SquadMemberCapacity(BaseModel):
    """Capacidade resumida de um membro da squad para planejamento WBS."""

    model_config = ConfigDict(extra="ignore")

    member_id: str = Field(..., min_length=1)
    name: str = Field(default="")
    role: str = Field(default="")
    available_hours: float = Field(default=40.0, ge=0.0)


class BreakdownEpicRequest(BaseModel):
    """Payload de entrada de `POST /v1/plan/breakdown-epic`."""

    model_config = ConfigDict(extra="ignore")

    space_key: str = Field(default="PDTI", min_length=1)
    epic_title: str = Field(..., min_length=1)
    description: str = Field(default="")
    objective: str = Field(default="")
    squad_capacity: List[SquadMemberCapacity] = Field(default_factory=list)


class PlannedTaskPayload(BaseModel):
    """Tarefa planejada na árvore WBS de resposta."""

    title: str
    item_type: str
    estimated_hours: float
    priority: Literal["low", "medium", "high", "critical"]
    suggested_assignee_id: Optional[str] = None
    depends_on_index: Optional[int] = None
    acceptance_criteria: List[str]


class BreakdownEpicResponse(BaseModel):
    """Resposta estruturada de `POST /v1/plan/breakdown-epic`."""

    epic_title: str
    tasks: List[PlannedTaskPayload]
    total_estimated_hours: float
    engine_mode: EngineMode
    model: str
    interacao_id: str
    latency_ms: int
    guardrails: GuardrailAuditPayload


class SlaRiskItemInput(BaseModel):
    """Item de entrada para cálculo determinístico N0 de risco de SLA."""

    model_config = ConfigDict(extra="ignore")

    code: str = Field(..., min_length=1)
    title: str = Field(default="")
    status: str = Field(default="IN_PROGRESS")
    active_business_mins: int = Field(default=0, ge=0)
    blocked_business_mins: int = Field(default=0, ge=0)
    sla_target_hours: float = Field(default=16.0, gt=0.0)
    due_date: str = Field(default="")
    assignee_id: str = Field(default="")
    assignee_open_items: int = Field(default=1, ge=0)


class PredictSlaRiskRequest(BaseModel):
    """Payload de entrada de `POST /v1/predict/sla-risk`."""

    model_config = ConfigDict(extra="ignore")

    space_key: str = Field(default="PDTI", min_length=1)
    reference_date: Optional[str] = None
    items: List[SlaRiskItemInput] = Field(default_factory=list)


class SlaRiskPredictionPayload(BaseModel):
    """Previsão quantílica N0 de risco de SLA para um item."""

    code: str
    risk_score: int
    risk_level: Literal["low", "medium", "high", "critical"]
    p50_remaining_hours: float
    p80_remaining_hours: float
    recommended_action: str


class PredictSlaRiskResponse(BaseModel):
    """Resposta determinística N0 de `POST /v1/predict/sla-risk`."""

    space_key: str
    engine_mode: str
    tokens_used: int
    predictions: List[SlaRiskPredictionPayload]
    latency_ms: int


class FinOpsLedgerEntryPayload(BaseModel):
    """Entrada individual do ledger FinOps 24h."""

    timestamp_utc: str
    route: str
    model: str
    tokens_in: int
    tokens_out: int
    cost_usd: float


class FinOpsSpendSummaryPayload(BaseModel):
    """Resumo compacto `spend_24h` embutido nas respostas das rotas `harnaissance`."""

    spend_24h_usd: float
    max_cost_usd_24h: float
    remaining_usd: float
    budget_exceeded: bool
    calls_24h: int


class FinOpsStatusResponse(FinOpsSpendSummaryPayload):
    """Resposta completa de `GET /v1/finops/status` e `PATCH /v1/finops/config`."""

    recent_entries: List[FinOpsLedgerEntryPayload] = Field(default_factory=list)


class FinOpsConfigUpdateRequest(BaseModel):
    """Payload de entrada de `PATCH /v1/finops/config` (rejeita negativo com HTTP 422)."""

    model_config = ConfigDict(extra="ignore")

    max_cost_usd_24h: float = Field(..., ge=0.0)


class CopilotActionsRequest(BaseModel):
    """Payload de entrada de `POST /v1/copilot-actions` (F1)."""

    model_config = ConfigDict(extra="ignore")

    space_key: str = Field(default="PDTI", min_length=1)
    question: str = Field(..., min_length=1)
    items_context: List[Any] = Field(default_factory=list)
    users_context: List[Dict[str, Any]] = Field(default_factory=list)
    areas_context: List[str] = Field(default_factory=list)

    @field_validator("items_context", "users_context", mode="before")
    @classmethod
    def _none_to_empty_list(cls, val: Any) -> List[Any]:
        if val is None:
            return []
        if isinstance(val, list):
            return val
        return [val]

    @field_validator("areas_context", mode="before")
    @classmethod
    def _normalize_areas(cls, val: Any) -> List[str]:
        return _coerce_string_list(val)


class ProposedActionPayload(BaseModel):
    """Ação estruturada proposta pelo Copiloto Agêntico aguardando confirmação humana."""

    id: str
    action_type: ActionType
    space_key: str
    title: str
    description: str = ""
    item_type: str = "Task"
    priority: str = "medium"
    status: str = "BACKLOG"
    area: str = ""
    assignee_id: str = ""
    assignee_name: str = ""
    parent_ref: str = ""
    item_code: str = ""
    due_date: str = ""
    estimated_hours: float = 0.0
    reason: str = ""


class CopilotActionsResponse(BaseModel):
    """Resposta contratual de `POST /v1/copilot-actions` (F1)."""

    answer_markdown: str
    cited_codes: List[str]
    proposed_actions: List[ProposedActionPayload]
    questions: List[str]
    model: str
    engine_mode: HarnEngineMode
    latency_ms: int
    spend_24h: FinOpsSpendSummaryPayload


class PlanCardRequest(BaseModel):
    """Payload de entrada de `POST /v1/plan-card` (F2)."""

    model_config = ConfigDict(extra="ignore")

    space_key: str = Field(default="PDTI", min_length=1)
    item_code: str = Field(default="")
    title: str = Field(..., min_length=1)
    description: str = Field(default="")
    item_type: str = Field(default="Task")
    area: str = Field(default="")
    existing_subtasks: List[str] = Field(default_factory=list)
    available_areas: List[str] = Field(default_factory=list)

    @field_validator("item_code", "description", "item_type", "area", mode="before")
    @classmethod
    def _none_to_str(cls, val: Any) -> str:
        return "" if val is None else str(val)

    @field_validator("existing_subtasks", "available_areas", mode="before")
    @classmethod
    def _coerce_plan_lists(cls, val: Any) -> List[str]:
        return _coerce_string_list(val)


class SuggestedSubtaskPayload(BaseModel):
    """Subtarefa prática sugerida pelo Planner IA de Card (F2)."""

    title: str
    item_type: str
    priority: str
    estimated_hours: float
    area: str


class PlanCardResponse(BaseModel):
    """Resposta contratual de `POST /v1/plan-card` (F2)."""

    refined_description: str
    acceptance_criteria: List[str]
    clarifying_questions: List[str]
    suggested_subtasks: List[SuggestedSubtaskPayload]
    suggested_touches: List[str]
    model: str
    engine_mode: HarnEngineMode
    latency_ms: int
    spend_24h: FinOpsSpendSummaryPayload


def create_app(
    *,
    synthesizer: Optional[CognitiveSynthesizer] = None,
    telemetry_writer: Optional[TelemetryWriter] = None,
    llm_copilot_actions_fn: Optional[Callable[..., tuple[Dict[str, Any], int, int]]] = None,
    llm_plan_card_fn: Optional[Callable[..., tuple[Dict[str, Any], int, int]]] = None,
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

    @application.middleware("http")
    async def propagate_w3c_traceparent(request: Request, call_next: Any) -> Any:
        traceparent = (request.headers.get("traceparent") or "").strip().lower()
        parts = traceparent.split("-")
        trace_id = parts[1] if len(parts) == 4 and len(parts[1]) == 32 else ""
        request.state.trace_id = trace_id
        response = await call_next(request)
        if trace_id:
            response.headers["X-Trace-Id"] = trace_id
        return response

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
            "model": runtime.sdk_model if runtime.enabled else CONTRACT_ENGINE_FALLBACK,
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

    @application.post(
        "/v1/justify-worklogs-batch",
        response_model=JustifyWorklogsBatchResponse,
    )
    async def post_justify_worklogs_batch(
        req: JustifyWorklogsBatchRequest,
    ) -> JustifyWorklogsBatchResponse:
        started = time.perf_counter()
        with otel_span("post_justify_worklogs_batch", {"batch_size": len(req.items)}):
            results = list(
                await asyncio.gather(
                    *(asyncio.to_thread(post_justify_worklog, item) for item in req.items)
                )
            )
        fallback_count = sum(
            1 for r in results if r.engine_mode in (CONTRACT_ENGINE_FALLBACK, "fallback_n0")
        )
        latency_ms = max(1, int((time.perf_counter() - started) * 1000))
        return JustifyWorklogsBatchResponse(
            results=results,
            total=len(results),
            succeeded=len(results) - fallback_count,
            fallback_count=fallback_count,
            latency_ms=latency_ms,
        )

    @application.post("/v1/plan/breakdown-epic", response_model=BreakdownEpicResponse)
    def post_plan_breakdown_epic(req: BreakdownEpicRequest) -> BreakdownEpicResponse:
        with otel_span("post_plan_breakdown_epic", {"space_key": req.space_key}):
            outcome = cog.breakdown_epic(
                space_key=req.space_key,
                epic_title=req.epic_title,
                description=req.description,
                objective=req.objective,
                squad_capacity=[m.model_dump() for m in req.squad_capacity],
            )
        record = telemetry.record_interaction(
            endpoint="/v1/plan/breakdown-epic",
            space_key=req.space_key,
            subject_key=req.epic_title[:120],
            request_payload_for_hash={
                "space_key": req.space_key,
                "epic_title": req.epic_title,
                "squad_count": len(req.squad_capacity),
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
                "tasks_count": len(outcome.tasks),
                "total_estimated_hours": outcome.total_estimated_hours,
            },
        )
        return BreakdownEpicResponse(
            epic_title=outcome.epic_title,
            tasks=[
                PlannedTaskPayload(
                    title=t.title,
                    item_type=t.item_type,
                    estimated_hours=t.estimated_hours,
                    priority=t.priority,
                    suggested_assignee_id=t.suggested_assignee_id,
                    depends_on_index=t.depends_on_index,
                    acceptance_criteria=t.acceptance_criteria,
                )
                for t in outcome.tasks
            ],
            total_estimated_hours=outcome.total_estimated_hours,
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

    @application.post("/v1/predict/sla-risk", response_model=PredictSlaRiskResponse)
    def post_predict_sla_risk(req: PredictSlaRiskRequest) -> PredictSlaRiskResponse:
        with otel_span("post_predict_sla_risk", {"items_count": len(req.items)}):
            outcome = predict_sla_risk(
                space_key=req.space_key,
                items=[it.model_dump() for it in req.items],
                reference_date=req.reference_date,
            )
        return PredictSlaRiskResponse(
            space_key=outcome.space_key,
            engine_mode=outcome.engine_mode,
            tokens_used=outcome.tokens_used,
            predictions=[
                SlaRiskPredictionPayload(
                    code=p.code,
                    risk_score=p.risk_score,
                    risk_level=p.risk_level,
                    p50_remaining_hours=p.p50_remaining_hours,
                    p80_remaining_hours=p.p80_remaining_hours,
                    recommended_action=p.recommended_action,
                )
                for p in outcome.predictions
            ],
            latency_ms=outcome.latency_ms,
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

    @application.get("/v1/finops/status", response_model=FinOpsStatusResponse)
    def get_finops_status_route() -> FinOpsStatusResponse:
        status_dict = get_finops_status()
        return FinOpsStatusResponse(**status_dict)

    @application.patch("/v1/finops/config", response_model=FinOpsStatusResponse)
    def patch_finops_config_route(req: FinOpsConfigUpdateRequest) -> FinOpsStatusResponse:
        try:
            updated = update_finops_config(req.max_cost_usd_24h)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        return FinOpsStatusResponse(**updated)

    @application.post("/v1/copilot-actions", response_model=CopilotActionsResponse)
    def post_copilot_actions(req: CopilotActionsRequest) -> CopilotActionsResponse:
        with otel_span("post_copilot_actions", {"space_key": req.space_key}):
            outcome = run_copilot_actions(
                space_key=req.space_key,
                question=req.question,
                items_context=req.items_context,
                users_context=req.users_context,
                areas_context=req.areas_context,
                llm_fn=llm_copilot_actions_fn,
            )

        telemetry.record_interaction(
            endpoint="/v1/copilot-actions",
            space_key=req.space_key,
            subject_key=req.question[:120],
            request_payload_for_hash={
                "space_key": req.space_key,
                "question": req.question,
                "items_count": len(req.items_context),
                "users_count": len(req.users_context),
                "areas_count": len(req.areas_context),
            },
            engine_mode=outcome.engine_mode,
            modelo=outcome.model,
            input_tokens=outcome.input_tokens,
            output_tokens=outcome.output_tokens,
            latency_ms=outcome.latency_ms,
            status="success" if outcome.engine_mode == "vertex" else "fallback_n0",
            pii_masked=outcome.pii_masked,
            faithfulness_passed=outcome.faithfulness_passed,
            hallucinated_codes_blocked=outcome.hallucinated_codes_blocked,
            metadata={
                "proposed_actions_count": len(outcome.proposed_actions),
                "questions_count": len(outcome.questions),
                "cited_codes": outcome.cited_codes,
            },
        )

        return CopilotActionsResponse(
            answer_markdown=outcome.answer_markdown,
            cited_codes=outcome.cited_codes,
            proposed_actions=[
                ProposedActionPayload(**a.to_dict()) for a in outcome.proposed_actions
            ],
            questions=outcome.questions,
            model=outcome.model,
            engine_mode=outcome.engine_mode,
            latency_ms=outcome.latency_ms,
            spend_24h=FinOpsSpendSummaryPayload(**outcome.spend_24h),
        )

    @application.post("/v1/plan-card", response_model=PlanCardResponse)
    def post_plan_card(req: PlanCardRequest) -> PlanCardResponse:
        with otel_span("post_plan_card", {"space_key": req.space_key, "item_code": req.item_code}):
            outcome = run_plan_card(
                space_key=req.space_key,
                item_code=req.item_code,
                title=req.title,
                description=req.description,
                item_type=req.item_type,
                area=req.area,
                existing_subtasks=req.existing_subtasks,
                available_areas=req.available_areas,
                llm_fn=llm_plan_card_fn,
            )

        telemetry.record_interaction(
            endpoint="/v1/plan-card",
            space_key=req.space_key,
            subject_key=f"{req.item_code}|{req.title[:80]}",
            request_payload_for_hash={
                "space_key": req.space_key,
                "item_code": req.item_code,
                "title": req.title,
                "item_type": req.item_type,
                "area": req.area,
            },
            engine_mode=outcome.engine_mode,
            modelo=outcome.model,
            input_tokens=outcome.input_tokens,
            output_tokens=outcome.output_tokens,
            latency_ms=outcome.latency_ms,
            work_item_code=req.item_code or None,
            status="success" if outcome.engine_mode == "vertex" else "fallback_n0",
            pii_masked=outcome.pii_masked,
            faithfulness_passed=True,
            metadata={
                "criteria_count": len(outcome.acceptance_criteria),
                "subtasks_count": len(outcome.suggested_subtasks),
                "touches": outcome.suggested_touches,
            },
        )

        return PlanCardResponse(
            refined_description=outcome.refined_description,
            acceptance_criteria=outcome.acceptance_criteria,
            clarifying_questions=outcome.clarifying_questions,
            suggested_subtasks=[
                SuggestedSubtaskPayload(**s.to_dict()) for s in outcome.suggested_subtasks
            ],
            suggested_touches=outcome.suggested_touches,
            model=outcome.model,
            engine_mode=outcome.engine_mode,
            latency_ms=outcome.latency_ms,
            spend_24h=FinOpsSpendSummaryPayload(**outcome.spend_24h),
        )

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
