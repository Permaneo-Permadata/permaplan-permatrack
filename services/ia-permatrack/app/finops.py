"""Motor FinOps 24h (`N0`) com ledger JSONL local e teto dinâmico de gastos por janela móvel.

Persistência padrão em `services/ia-permatrack/data/`:
- `spend_ledger.jsonl`: histórico append-only de chamadas cognitivas e custos estimados em USD.
- `finops_config.json`: configuração persistida (`max_cost_usd_24h`, padrão `5.0`).

Suporta override via variável de ambiente `FINOPS_DATA_DIR` para testes isolados.
"""

from __future__ import annotations

import json
import os
import threading
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

DEFAULT_MAX_COST_USD_24H = 5.0
WINDOW_HOURS = 24
RECENT_ENTRIES_LIMIT = 20

# Preços por 1M tokens (USD) — Gemini 2.5 / 3.8 Flash como referência padrão FinOps
_MODEL_PRICING_PER_1M: Dict[str, tuple[float, float]] = {
    "vertex-gemini-2.5-flash": (0.15, 0.60),
    "gemini-2.5-flash": (0.15, 0.60),
    "gemini-3.8-flash": (0.15, 0.60),
    "gemini-4-hydrogen": (0.30, 1.20),
    "orchestrator-gemini-4-carbon": (0.50, 2.00),
}
_DEFAULT_VERTEX_PRICING = (0.15, 0.60)
_FALLBACK_MODELS = {
    "deterministic-n0-fallback",
    "n0-deterministic-fallback",
    "n0-budget-cap",
    "fallback_n0",
}

_FINOPS_LOCK = threading.Lock()


def resolve_finops_data_dir(data_dir: Optional[Path | str] = None) -> Path:
    """Resolve o diretório de dados FinOps respeitando override explícito ou `FINOPS_DATA_DIR`."""
    if data_dir is not None:
        return Path(data_dir)
    env_dir = (os.environ.get("FINOPS_DATA_DIR") or "").strip()
    if env_dir:
        return Path(env_dir)
    return Path(__file__).resolve().parent.parent / "data"


def _config_path(data_dir: Optional[Path | str] = None) -> Path:
    return resolve_finops_data_dir(data_dir) / "finops_config.json"


def _ledger_path(data_dir: Optional[Path | str] = None) -> Path:
    return resolve_finops_data_dir(data_dir) / "spend_ledger.jsonl"


def estimate_cost_usd(
    model: str,
    tokens_in: int,
    tokens_out: int,
    *,
    is_vertex: bool = False,
) -> float:
    """Calcula custo estimado em USD para uma chamada (US$ 0.0 para fallback N0)."""
    norm_model = (model or "").strip().lower()
    if (not is_vertex) or (not norm_model) or (norm_model in _FALLBACK_MODELS):
        return 0.0

    in_rate, out_rate = _MODEL_PRICING_PER_1M.get(norm_model, _DEFAULT_VERTEX_PRICING)
    safe_in = max(0, int(tokens_in))
    safe_out = max(0, int(tokens_out))
    raw_cost = (safe_in / 1_000_000.0) * in_rate + (safe_out / 1_000_000.0) * out_rate
    # Mínimo rastreável quando Vertex responde com sucesso
    return round(max(0.000001, raw_cost), 6)


def _read_max_cost_unlocked(data_dir: Optional[Path | str] = None) -> float:
    cfg_file = _config_path(data_dir)
    if not cfg_file.exists():
        return DEFAULT_MAX_COST_USD_24H
    try:
        raw = json.loads(cfg_file.read_text(encoding="utf-8"))
        val = float(raw.get("max_cost_usd_24h", DEFAULT_MAX_COST_USD_24H))
        return round(max(0.0, val), 6)
    except (OSError, ValueError, TypeError, json.JSONDecodeError):
        return DEFAULT_MAX_COST_USD_24H


def _parse_iso_utc(raw_ts: str) -> Optional[datetime]:
    if not raw_ts:
        return None
    try:
        dt = datetime.fromisoformat(raw_ts.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except ValueError:
        return None


def _read_entries_24h_unlocked(data_dir: Optional[Path | str] = None) -> List[Dict[str, Any]]:
    ledger_file = _ledger_path(data_dir)
    if not ledger_file.exists():
        return []
    cutoff = datetime.now(timezone.utc) - timedelta(hours=WINDOW_HOURS)
    entries: List[Dict[str, Any]] = []
    try:
        text = ledger_file.read_text(encoding="utf-8")
    except OSError:
        return []
    for line in text.splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            row = json.loads(line)
        except json.JSONDecodeError:
            continue
        ts = _parse_iso_utc(str(row.get("timestamp_utc") or ""))
        if ts is None or ts < cutoff:
            continue
        entries.append(
            {
                "timestamp_utc": str(row.get("timestamp_utc") or ""),
                "route": str(row.get("route") or ""),
                "model": str(row.get("model") or ""),
                "tokens_in": max(0, int(row.get("tokens_in") or 0)),
                "tokens_out": max(0, int(row.get("tokens_out") or 0)),
                "cost_usd": round(max(0.0, float(row.get("cost_usd") or 0.0)), 6),
            }
        )
    return entries


def get_finops_status(data_dir: Optional[Path | str] = None) -> Dict[str, Any]:
    """Retorna o status consolidado FinOps da janela móvel de 24h."""
    with _FINOPS_LOCK:
        max_cost = _read_max_cost_unlocked(data_dir)
        entries_24h = _read_entries_24h_unlocked(data_dir)

    spend_24h = round(sum(float(e["cost_usd"]) for e in entries_24h), 6)
    budget_exceeded = bool(max_cost > 0.0 and spend_24h >= max_cost)
    remaining = round(max(0.0, max_cost - spend_24h), 6) if max_cost > 0.0 else 0.0
    recent = list(reversed(entries_24h[-RECENT_ENTRIES_LIMIT:]))

    return {
        "spend_24h_usd": spend_24h,
        "max_cost_usd_24h": max_cost,
        "remaining_usd": remaining,
        "budget_exceeded": budget_exceeded,
        "calls_24h": len(entries_24h),
        "recent_entries": recent,
    }


def get_finops_summary(data_dir: Optional[Path | str] = None) -> Dict[str, Any]:
    """Retorna o bloco compacto `spend_24h` usado nas respostas das rotas cognitivas."""
    st = get_finops_status(data_dir=data_dir)
    return {
        "spend_24h_usd": st["spend_24h_usd"],
        "max_cost_usd_24h": st["max_cost_usd_24h"],
        "remaining_usd": st["remaining_usd"],
        "budget_exceeded": st["budget_exceeded"],
        "calls_24h": st["calls_24h"],
    }


def update_finops_config(
    max_cost_usd_24h: float,
    data_dir: Optional[Path | str] = None,
) -> Dict[str, Any]:
    """Atualiza e persiste o teto FinOps 24h (`max_cost_usd_24h >= 0`) retornando o novo status."""
    val = float(max_cost_usd_24h)
    if val < 0.0:
        raise ValueError("max_cost_usd_24h deve ser >= 0.0")
    rounded = round(val, 6)
    payload = {
        "max_cost_usd_24h": rounded,
        "updated_at_utc": datetime.now(timezone.utc).isoformat(),
    }
    with _FINOPS_LOCK:
        cfg_file = _config_path(data_dir)
        cfg_file.parent.mkdir(parents=True, exist_ok=True)
        cfg_file.write_text(
            json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
    return get_finops_status(data_dir=data_dir)


def record_spend(
    route: str,
    model: str,
    tokens_in: int,
    tokens_out: int,
    cost_usd: Optional[float] = None,
    *,
    is_vertex: bool = False,
    data_dir: Optional[Path | str] = None,
) -> Dict[str, Any]:
    """Registra uma entrada auditável no ledger JSONL `spend_ledger.jsonl`."""
    safe_in = max(0, int(tokens_in))
    safe_out = max(0, int(tokens_out))
    resolved_cost = (
        round(max(0.0, float(cost_usd)), 6)
        if cost_usd is not None
        else estimate_cost_usd(model, safe_in, safe_out, is_vertex=is_vertex)
    )
    entry = {
        "timestamp_utc": datetime.now(timezone.utc).isoformat(),
        "route": str(route or ""),
        "model": str(model or ""),
        "tokens_in": safe_in,
        "tokens_out": safe_out,
        "cost_usd": resolved_cost,
    }
    with _FINOPS_LOCK:
        ledger_file = _ledger_path(data_dir)
        ledger_file.parent.mkdir(parents=True, exist_ok=True)
        with ledger_file.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(entry, ensure_ascii=False) + "\n")
    return entry


def is_budget_exceeded(data_dir: Optional[Path | str] = None) -> bool:
    """Retorna True quando `max_cost_usd_24h > 0` e `spend_24h_usd >= max_cost_usd_24h`."""
    return bool(get_finops_status(data_dir=data_dir)["budget_exceeded"])
