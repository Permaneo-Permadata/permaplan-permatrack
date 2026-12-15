"""Telemetria IAOps compatível com `permai-agentes.agent_telemetria` (`interacoes` e `feedback`).

Grava registros determinísticos auditáveis em JSONL local (`interacoes.jsonl`, `feedback.jsonl`)
e expõe hook opcional de exportação streaming para Google BigQuery (`permai-agentes.agent_telemetria`).
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import time
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Dict, Iterator, List, Optional

import httpx
from pydantic import BaseModel, Field

from .guardrails import mask_pii

logger = logging.getLogger("ia_permatrack.telemetry")

# Namespace UUID canônico da Permaneo para geração determinística UUIDv5 de `interacao_id`
PERMANEO_TELEMETRY_NAMESPACE = uuid.uuid5(
    uuid.NAMESPACE_DNS,
    "iaops.permatrack.grupopermaneo.com.br",
)

AGENT_NAME_DEFAULT = "agente_permatrack"
AGENT_VERSION_DEFAULT = "v1.0.0"
BQ_PROJECT_DEFAULT = "permai-agentes"
BQ_DATASET_DEFAULT = "agent_telemetria"


def compute_payload_fingerprint(payload: Dict[str, Any]) -> str:
    """Calcula SHA-256 canônico estável sobre um dicionário de entrada."""
    canonical_json = json.dumps(payload, sort_keys=True, ensure_ascii=False, default=str)
    return hashlib.sha256(canonical_json.encode("utf-8")).hexdigest()[:24]


def generate_interacao_id(
    endpoint: str,
    space_key: str,
    subject_key: str,
    payload_fingerprint: str,
    agent_name: str = AGENT_NAME_DEFAULT,
) -> str:
    """Gera `interacao_id` UUID5 determinístico auditável."""
    seed = f"{agent_name}|{endpoint.strip()}|{space_key.strip().upper()}|{subject_key.strip()}|{payload_fingerprint}"
    return str(uuid.uuid5(PERMANEO_TELEMETRY_NAMESPACE, seed))


def generate_feedback_id(
    interacao_id: str,
    reviewer: str,
    verdict: str,
) -> str:
    """Gera `feedback_id` UUID5 determinístico vinculado a `interacao_id`."""
    seed = f"feedback|{interacao_id.strip()}|{reviewer.strip().lower()}|{verdict.strip().lower()}"
    return str(uuid.uuid5(PERMANEO_TELEMETRY_NAMESPACE, seed))


def estimate_tokens(text: str) -> int:
    """Estimativa rápida determinística (~4 chars/token) quando o motor opera em fallback local N0."""
    if not text:
        return 0
    return max(1, (len(text) + 3) // 4)


class InteractionRecord(BaseModel):
    """Linha compatível com `permai-agentes.agent_telemetria.interacoes`."""

    interacao_id: str
    timestamp_utc: str = Field(
        default_factory=lambda: datetime.now(timezone.utc).isoformat()
    )
    project_id: str = BQ_PROJECT_DEFAULT
    dataset_id: str = BQ_DATASET_DEFAULT
    table_id: str = "interacoes"
    agent_name: str = AGENT_NAME_DEFAULT
    versao_agente: str = AGENT_VERSION_DEFAULT
    endpoint: str
    space_key: str
    work_item_code: Optional[str] = None
    engine_mode: str
    modelo: str
    input_tokens: int = Field(ge=0)
    output_tokens: int = Field(ge=0)
    total_tokens: int = Field(ge=0)
    latency_ms: int = Field(ge=0)
    status: str = "success"
    pii_masked: bool = False
    faithfulness_passed: bool = True
    hallucinated_codes_blocked: List[str] = Field(default_factory=list)
    low_evidence_flag: bool = False
    metadata_json: str = "{}"


class FeedbackRecord(BaseModel):
    """Linha compatível com `permai-agentes.agent_telemetria.feedback`."""

    feedback_id: str
    interacao_id: str
    timestamp_utc: str = Field(
        default_factory=lambda: datetime.now(timezone.utc).isoformat()
    )
    project_id: str = BQ_PROJECT_DEFAULT
    dataset_id: str = BQ_DATASET_DEFAULT
    table_id: str = "feedback"
    agent_name: str = AGENT_NAME_DEFAULT
    versao_agente: str = AGENT_VERSION_DEFAULT
    verdict: str
    rating: int = Field(default=5, ge=1, le=5)
    reviewer: str = "system"
    comment: str = ""


class TelemetryWriter:
    """Gravador resiliente de telemetria em JSONL local + hook opcional para BigQuery."""

    def __init__(
        self,
        log_dir: Optional[Path | str] = None,
        project_id: Optional[str] = None,
        dataset_id: Optional[str] = None,
        enable_bigquery: Optional[bool] = None,
        bq_exporter: Optional[Callable[[str, Dict[str, Any]], bool]] = None,
    ) -> None:
        default_dir = Path(__file__).resolve().parent.parent / "logs"
        env_dir = os.environ.get("TELEMETRY_LOG_DIR")
        resolved_dir = Path(log_dir) if log_dir is not None else (Path(env_dir) if env_dir else default_dir)
        self.log_dir = resolved_dir
        self.project_id = project_id or os.environ.get("TELEMETRY_BQ_PROJECT", BQ_PROJECT_DEFAULT)
        self.dataset_id = dataset_id or os.environ.get("TELEMETRY_BQ_DATASET", BQ_DATASET_DEFAULT)
        if enable_bigquery is None:
            self.enable_bigquery = os.environ.get("TELEMETRY_ENABLE_BIGQUERY", "false").lower() in (
                "1",
                "true",
                "yes",
            )
        else:
            self.enable_bigquery = enable_bigquery
        self._bq_exporter = bq_exporter

    @property
    def interacoes_path(self) -> Path:
        return self.log_dir / "interacoes.jsonl"

    @property
    def feedback_path(self) -> Path:
        return self.log_dir / "feedback.jsonl"

    def _append_jsonl(self, target_file: Path, row: Dict[str, Any]) -> None:
        target_file.parent.mkdir(parents=True, exist_ok=True)
        line = json.dumps(row, ensure_ascii=False)
        with target_file.open("a", encoding="utf-8") as fh:
            fh.write(line + "\n")

    def export_row_to_bigquery(self, table_name: str, row: Dict[str, Any]) -> bool:
        """Exporta linha para `permai-agentes.agent_telemetria.<table_name>` via BigQuery SDK ou hook injetado."""
        full_table_id = f"{self.project_id}.{self.dataset_id}.{table_name}"
        if self._bq_exporter is not None:
            try:
                return bool(self._bq_exporter(full_table_id, row))
            except Exception as exc:  # pragma: no cover - proteção resiliente
                logger.warning("Falha no hook customizado BigQuery (%s): %s", full_table_id, exc)
                return False

        if not self.enable_bigquery:
            return False

        try:
            from google.cloud import bigquery  # type: ignore[import-untyped]

            client = bigquery.Client(project=self.project_id)
            errors = client.insert_rows_json(full_table_id, [row])
            if errors:
                logger.warning("Erros ao inserir telemetria no BigQuery (%s): %s", full_table_id, errors)
                return False
            return True
        except Exception as exc:
            logger.warning("Exportação BigQuery indisponível (%s), mantendo JSONL local: %s", full_table_id, exc)
            return False

    def record_interaction(
        self,
        *,
        endpoint: str,
        space_key: str,
        subject_key: str,
        request_payload_for_hash: Dict[str, Any],
        engine_mode: str,
        modelo: str,
        input_tokens: int,
        output_tokens: int,
        latency_ms: int,
        work_item_code: Optional[str] = None,
        status: str = "success",
        pii_masked: bool = False,
        faithfulness_passed: bool = True,
        hallucinated_codes_blocked: Optional[List[str]] = None,
        low_evidence_flag: bool = False,
        metadata: Optional[Dict[str, Any]] = None,
    ) -> InteractionRecord:
        """Cria e persiste evento de interação (`interacoes.jsonl` + BigQuery opcional)."""
        fingerprint = compute_payload_fingerprint(request_payload_for_hash)
        interacao_id = generate_interacao_id(
            endpoint=endpoint,
            space_key=space_key,
            subject_key=subject_key,
            payload_fingerprint=fingerprint,
        )
        safe_in = max(0, int(input_tokens))
        safe_out = max(0, int(output_tokens))
        record = InteractionRecord(
            interacao_id=interacao_id,
            project_id=self.project_id,
            dataset_id=self.dataset_id,
            endpoint=endpoint,
            space_key=space_key,
            work_item_code=work_item_code,
            engine_mode=engine_mode,
            modelo=modelo,
            input_tokens=safe_in,
            output_tokens=safe_out,
            total_tokens=safe_in + safe_out,
            latency_ms=max(0, int(latency_ms)),
            status=status,
            pii_masked=pii_masked,
            faithfulness_passed=faithfulness_passed,
            hallucinated_codes_blocked=list(hallucinated_codes_blocked or []),
            low_evidence_flag=low_evidence_flag,
            metadata_json=json.dumps(metadata or {}, ensure_ascii=False, sort_keys=True),
        )
        row = record.model_dump()
        self._append_jsonl(self.interacoes_path, row)
        self.export_row_to_bigquery("interacoes", row)
        return record

    def record_feedback(
        self,
        *,
        interacao_id: str,
        verdict: str,
        rating: int = 5,
        reviewer: str = "system",
        comment: str = "",
    ) -> FeedbackRecord:
        """Cria e persiste evento de feedback humano/gestor (`feedback.jsonl` + BigQuery opcional)."""
        masked_comment = mask_pii(comment).sanitized_text
        feedback_id = generate_feedback_id(
            interacao_id=interacao_id,
            reviewer=reviewer,
            verdict=verdict,
        )
        record = FeedbackRecord(
            feedback_id=feedback_id,
            interacao_id=interacao_id,
            project_id=self.project_id,
            dataset_id=self.dataset_id,
            verdict=verdict,
            rating=rating,
            reviewer=reviewer,
            comment=masked_comment,
        )
        row = record.model_dump()
        self._append_jsonl(self.feedback_path, row)
        self.export_row_to_bigquery("feedback", row)
        return record


def build_otel_span_payload(
    *,
    name: str,
    trace_id: Optional[str] = None,
    span_id: Optional[str] = None,
    start_time_unix_nano: int,
    end_time_unix_nano: int,
    attributes: Optional[Dict[str, Any]] = None,
    status_code: int = 1,
) -> Dict[str, Any]:
    """Constrói payload OTLP/JSON compatível com OpenTelemetry Collector."""
    tid = trace_id or uuid.uuid4().hex
    sid = span_id or uuid.uuid4().hex[:16]
    otel_attrs = [
        {"key": str(k), "value": {"stringValue": str(v)}}
        for k, v in (attributes or {}).items()
    ]
    return {
        "resourceSpans": [
            {
                "resource": {
                    "attributes": [
                        {"key": "service.name", "value": {"stringValue": "ia-permatrack"}},
                        {"key": "agent.name", "value": {"stringValue": AGENT_NAME_DEFAULT}},
                    ]
                },
                "scopeSpans": [
                    {
                        "scope": {"name": "ia_permatrack.telemetry", "version": AGENT_VERSION_DEFAULT},
                        "spans": [
                            {
                                "traceId": tid,
                                "spanId": sid,
                                "name": name,
                                "kind": 1,
                                "startTimeUnixNano": str(start_time_unix_nano),
                                "endTimeUnixNano": str(end_time_unix_nano),
                                "attributes": otel_attrs,
                                "status": {"code": status_code},
                            }
                        ],
                    }
                ],
            }
        ]
    }


def emit_otel_span(
    *,
    name: str,
    start_time_unix_nano: int,
    end_time_unix_nano: int,
    attributes: Optional[Dict[str, Any]] = None,
    status_code: int = 1,
    http_post: Optional[Callable[..., Any]] = None,
) -> Dict[str, Any]:
    """Emite span estruturado OTel; exporta via OTLP HTTP se OTEL_EXPORTER_OTLP_ENDPOINT existir."""
    payload = build_otel_span_payload(
        name=name,
        start_time_unix_nano=start_time_unix_nano,
        end_time_unix_nano=end_time_unix_nano,
        attributes=attributes,
        status_code=status_code,
    )
    endpoint = (os.environ.get("OTEL_EXPORTER_OTLP_ENDPOINT") or "").strip().rstrip("/")
    if not endpoint:
        return {"exported": False, "reason": "otlp_endpoint_not_configured", "payload": payload}

    traces_url = endpoint if endpoint.endswith("/v1/traces") else f"{endpoint}/v1/traces"
    try:
        poster = http_post or httpx.post
        resp = poster(
            traces_url,
            json=payload,
            headers={"Content-Type": "application/json"},
            timeout=2.0,
        )
        ok = 200 <= int(getattr(resp, "status_code", 200)) < 300
        return {"exported": ok, "url": traces_url, "payload": payload}
    except Exception as exc:  # pragma: no cover - proteção resiliente
        logger.debug("Exportação OTLP ignorada (%s): %s", traces_url, exc)
        return {"exported": False, "reason": str(exc), "payload": payload}


@contextmanager
def otel_span(
    name: str,
    attributes: Optional[Dict[str, Any]] = None,
) -> Iterator[Dict[str, Any]]:
    """Context manager para instrumentação leve de spans OTel sem bloquear se OTLP estiver ausente."""
    start_ns = time.time_ns()
    span_attrs: Dict[str, Any] = dict(attributes or {})
    status_code = 1
    try:
        yield span_attrs
    except Exception:
        status_code = 2
        raise
    finally:
        end_ns = time.time_ns()
        emit_otel_span(
            name=name,
            start_time_unix_nano=start_ns,
            end_time_unix_nano=end_ns,
            attributes=span_attrs,
            status_code=status_code,
        )
