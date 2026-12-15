"""Testes automatizados das funcionalidades `harnaissance` no microsserviço `ia-permatrack`:
- F1: `POST /v1/copilot-actions` (criação de épico + tarefas com `parent_ref`, `move_status`, `assign_user`, ambiguidade, Vertex)
- F2: `POST /v1/plan-card` (refinamento, DoD, perguntas, subtarefas, `suggested_touches`)
- F6: `GET /v1/finops/status`, `PATCH /v1/finops/config` (inclui 422 negativo) e ativação de `n0-budget-cap`
"""

from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List

import pytest
from fastapi.testclient import TestClient

from app.finops import (
    DEFAULT_MAX_COST_USD_24H,
    estimate_cost_usd,
    get_finops_status,
    is_budget_exceeded,
    record_spend,
    update_finops_config,
)
from app.main import create_app
from app.synthesizer import CognitiveSynthesizer
from app.telemetry import TelemetryWriter


@pytest.fixture(autouse=True)
def _isolated_harn_env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Path:
    """Isola variáveis de ambiente e diretório FinOps em `tmp_path` para cada teste."""
    finops_dir = tmp_path / "finops_data"
    monkeypatch.setenv("FINOPS_DATA_DIR", str(finops_dir))
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("GOOGLE_GENAI_USE_VERTEXAI", raising=False)
    monkeypatch.delenv("IA_FORCE_DETERMINISTIC", raising=False)
    monkeypatch.delenv("TELEMETRY_ENABLE_BIGQUERY", raising=False)
    return finops_dir


@pytest.fixture()
def harn_client(tmp_path: Path) -> TestClient:
    app = create_app(
        synthesizer=CognitiveSynthesizer(),
        telemetry_writer=TelemetryWriter(log_dir=tmp_path / "telemetry"),
    )
    return TestClient(app)


# ============================================================================
# F1: COPILOTO AGÊNTICO (`POST /v1/copilot-actions`)
# ============================================================================


def test_f1_copilot_actions_creates_epic_and_linked_subtasks_with_parent_ref(
    harn_client: TestClient,
) -> None:
    resp = harn_client.post(
        "/v1/copilot-actions",
        json={
            "space_key": "PDTI",
            "question": "Crie o épico Campanha XPTO e quebre em 3 tarefas para Marketing, Dados e Comercial",
            "items_context": [],
            "users_context": [
                {"id": "usr_vp", "name": "Vinicius Pinheiro", "area": "Dados & IA"},
                {"id": "usr_mk", "name": "Ana Souza", "area": "Marketing"},
            ],
            "areas_context": ["Dados & IA", "Marketing", "Comercial"],
        },
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["engine_mode"] == "fallback_n0"
    assert body["model"] == "n0-deterministic-fallback"
    assert body["questions"] == []
    assert "spend_24h" in body
    assert body["spend_24h"]["calls_24h"] == 1
    assert body["spend_24h"]["spend_24h_usd"] == 0.0

    actions = body["proposed_actions"]
    assert len(actions) == 4

    epic = actions[0]
    assert epic["id"] == "act_1"
    assert epic["action_type"] == "create_item"
    assert epic["item_type"] == "Epic"
    assert epic["space_key"] == "PDTI"
    assert "Campanha XPTO" in epic["title"]
    assert epic["parent_ref"] == ""

    child_tasks = actions[1:]
    assert len(child_tasks) == 3
    for child in child_tasks:
        assert child["action_type"] == "create_item"
        assert child["item_type"] == "Task"
        assert child["parent_ref"] == "act_1"
        assert "Campanha XPTO" in child["title"]

    child_areas = [c["area"] for c in child_tasks]
    assert child_areas == ["Marketing", "Dados & IA", "Comercial"]
    # Usuário Vinicius Pinheiro deve ser sugerido automaticamente para Dados & IA
    dados_task = next(c for c in child_tasks if c["area"] == "Dados & IA")
    assert dados_task["assignee_id"] == "usr_vp"
    assert dados_task["assignee_name"] == "Vinicius Pinheiro"


def test_f1_copilot_actions_move_status_and_assign_user(harn_client: TestClient) -> None:
    # 1. Mover PDTI-242 para Homologação
    resp_move = harn_client.post(
        "/v1/copilot-actions",
        json={
            "space_key": "PDTI",
            "question": "Mover PDTI-242 para Homologação",
            "items_context": [
                {"code": "PDTI-242", "title": "Validador Determinístico N0", "status": "DESENVOLVIMENTO"}
            ],
            "users_context": [],
            "areas_context": ["Dados & IA"],
        },
    )
    assert resp_move.status_code == 200
    body_move = resp_move.json()
    assert "PDTI-242" in body_move["cited_codes"]
    assert len(body_move["proposed_actions"]) == 1
    move_act = body_move["proposed_actions"][0]
    assert move_act["action_type"] == "move_status"
    assert move_act["item_code"] == "PDTI-242"
    assert move_act["status"] == "HOMOLOGACAO"
    assert move_act["space_key"] == "PDTI"

    # 2. Atribuir PDTI-260 para Yuri
    resp_assign = harn_client.post(
        "/v1/copilot-actions",
        json={
            "space_key": "PDTI",
            "question": "Atribuir PDTI-260 para Yuri",
            "items_context": [
                {"code": "PDTI-260", "title": "Exportador de Timesheet", "status": "BACKLOG"}
            ],
            "users_context": [
                {"id": "usr_yr", "name": "Yuri Almeida", "area": "Dados & IA"},
            ],
            "areas_context": ["Dados & IA"],
        },
    )
    assert resp_assign.status_code == 200
    body_assign = resp_assign.json()
    assert len(body_assign["proposed_actions"]) == 1
    assign_act = body_assign["proposed_actions"][0]
    assert assign_act["action_type"] == "assign_user"
    assert assign_act["item_code"] == "PDTI-260"
    assert assign_act["assignee_id"] == "usr_yr"
    assert assign_act["assignee_name"] == "Yuri Almeida"
    assert body_assign["questions"] == []


def test_f1_copilot_actions_multi_clause_and_ambiguity_questions(harn_client: TestClient) -> None:
    # Multi-cláusula combinada
    resp_multi = harn_client.post(
        "/v1/copilot-actions",
        json={
            "space_key": "PDTI",
            "question": "Mover PDTI-242 para Homologação e atribuir PDTI-260 para Yuri",
            "items_context": [],
            "users_context": [{"id": "usr_yr", "name": "Yuri Almeida", "area": "Dados & IA"}],
            "areas_context": ["Dados & IA"],
        },
    )
    assert resp_multi.status_code == 200
    acts = resp_multi.json()["proposed_actions"]
    assert len(acts) == 2
    assert acts[0]["action_type"] == "move_status"
    assert acts[0]["item_code"] == "PDTI-242"
    assert acts[1]["action_type"] == "assign_user"
    assert acts[1]["item_code"] == "PDTI-260"

    # Pedido ambíguo sem código do ticket -> retorna questions
    resp_ambig = harn_client.post(
        "/v1/copilot-actions",
        json={
            "space_key": "PDTI",
            "question": "Mover para Homologação",
            "items_context": [],
            "users_context": [],
            "areas_context": [],
        },
    )
    assert resp_ambig.status_code == 200
    body_ambig = resp_ambig.json()
    assert body_ambig["proposed_actions"] == []
    assert len(body_ambig["questions"]) >= 1
    assert "PDTI-242" in body_ambig["questions"][0] or "código" in body_ambig["questions"][0].lower()


# ============================================================================
# F2: PLANNER IA DE CARD (`POST /v1/plan-card`)
# ============================================================================


def test_f2_plan_card_generates_dod_subtasks_questions_and_touches(harn_client: TestClient) -> None:
    resp = harn_client.post(
        "/v1/plan-card",
        json={
            "space_key": "PDTI",
            "item_code": "PDTI-260",
            "title": "Exportador Executivo de Timesheet",
            "description": "Exportar horas mensais de `permatrack_worklogs` em app/export_timesheet.py",
            "item_type": "Task",
            "area": "Dados & IA",
            "existing_subtasks": [],
            "available_areas": ["Dados & IA", "Comercial", "Marketing"],
        },
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["engine_mode"] == "fallback_n0"
    assert body["model"] == "n0-deterministic-fallback"
    assert "### Objetivo" in body["refined_description"]
    assert 3 <= len(body["acceptance_criteria"]) <= 5
    assert len(body["clarifying_questions"]) >= 1  # Descrição curta/vaga dispara perguntas
    assert 3 <= len(body["suggested_subtasks"]) <= 4
    for sub in body["suggested_subtasks"]:
        assert sub["title"]
        assert sub["item_type"] == "Sub-task"
        assert sub["priority"] in ("low", "medium", "high", "critical")
        assert sub["estimated_hours"] > 0
        assert sub["area"] == "Dados & IA"

    assert "permatrack_worklogs" in body["suggested_touches"]
    assert "app/export_timesheet.py" in body["suggested_touches"]
    assert body["spend_24h"]["calls_24h"] >= 1


# ============================================================================
# F6: MOTOR FINOPS 24H + CONFIGURAÇÃO + BUDGET CAP (`n0-budget-cap`)
# ============================================================================


def test_f6_finops_status_config_validation_and_sliding_window(
    harn_client: TestClient,
    tmp_path: Path,
) -> None:
    # 1. Status inicial padrão
    st_resp = harn_client.get("/v1/finops/status")
    assert st_resp.status_code == 200
    st = st_resp.json()
    assert st["max_cost_usd_24h"] == DEFAULT_MAX_COST_USD_24H
    assert st["spend_24h_usd"] == 0.0
    assert st["remaining_usd"] == 5.0
    assert st["budget_exceeded"] is False
    assert st["calls_24h"] == 0
    assert st["recent_entries"] == []

    # 2. PATCH válido persiste configuração
    patch_ok = harn_client.patch("/v1/finops/config", json={"max_cost_usd_24h": 2.5})
    assert patch_ok.status_code == 200
    assert patch_ok.json()["max_cost_usd_24h"] == 2.5
    assert patch_ok.json()["remaining_usd"] == 2.5

    # 3. PATCH negativo retorna HTTP 422
    patch_bad = harn_client.patch("/v1/finops/config", json={"max_cost_usd_24h": -0.5})
    assert patch_bad.status_code == 422

    # 4. Verifica janela móvel de 24h ignorando entradas antigas (> 24h)
    finops_dir = tmp_path / "finops_data"
    ledger = finops_dir / "spend_ledger.jsonl"
    old_ts = (datetime.now(timezone.utc) - timedelta(hours=30)).isoformat()
    ledger.parent.mkdir(parents=True, exist_ok=True)
    with ledger.open("a", encoding="utf-8") as fh:
        fh.write(
            json.dumps(
                {
                    "timestamp_utc": old_ts,
                    "route": "/v1/copilot-ask",
                    "model": "vertex-gemini-2.5-flash",
                    "tokens_in": 100000,
                    "tokens_out": 50000,
                    "cost_usd": 4.99,
                }
            )
            + "\n"
        )
    # Registro recente
    record_spend("/v1/copilot-actions", "vertex-gemini-2.5-flash", 10000, 2000, 0.05)

    st_after = harn_client.get("/v1/finops/status").json()
    assert st_after["calls_24h"] == 1
    assert st_after["spend_24h_usd"] == pytest.approx(0.05, abs=1e-6)
    assert st_after["remaining_usd"] == pytest.approx(2.45, abs=1e-6)
    assert st_after["budget_exceeded"] is False
    assert len(st_after["recent_entries"]) == 1
    assert st_after["recent_entries"][0]["route"] == "/v1/copilot-actions"


def test_f6_budget_cap_skips_vertex_and_returns_n0_budget_cap_across_all_routes(
    tmp_path: Path,
) -> None:
    llm_calls: List[str] = []

    def _mock_worklog_llm(**_: Any) -> tuple[Dict[str, Any], int, int]:
        llm_calls.append("justify-worklog")
        return ({"justification": "Alocação de 2.0h em PDTI-246.", "sla_note": "SLA ok."}, 5000, 2000)

    def _mock_copilot_llm(**_: Any) -> tuple[Dict[str, Any], int, int]:
        llm_calls.append("copilot-ask")
        return ({"answer_markdown": "Resumo **PDTI-246**."}, 5000, 2000)

    def _mock_actions_llm(**_: Any) -> tuple[Dict[str, Any], int, int]:
        llm_calls.append("copilot-actions")
        return (
            {
                "answer_markdown": "Ação proposta pelo Vertex.",
                "proposed_actions": [
                    {
                        "id": "act_1",
                        "action_type": "move_status",
                        "space_key": "PDTI",
                        "title": "Mover PDTI-242",
                        "item_code": "PDTI-242",
                        "status": "HOMOLOGACAO",
                        "reason": "Vertex",
                    }
                ],
                "questions": [],
            },
            8000,
            3000,
        )

    def _mock_plan_llm(**_: Any) -> tuple[Dict[str, Any], int, int]:
        llm_calls.append("plan-card")
        return (
            {
                "refined_description": "### Objetivo\nPlano Vertex",
                "acceptance_criteria": ["Critério 1", "Critério 2", "Critério 3"],
                "clarifying_questions": [],
                "suggested_subtasks": [
                    {
                        "title": "Subtarefa Vertex",
                        "item_type": "Sub-task",
                        "priority": "high",
                        "estimated_hours": 2.0,
                        "area": "Dados & IA",
                    }
                ],
                "suggested_touches": ["permatrack_worklogs"],
            },
            6000,
            2500,
        )

    app = create_app(
        synthesizer=CognitiveSynthesizer(
            llm_worklog_fn=_mock_worklog_llm,
            llm_copilot_fn=_mock_copilot_llm,
        ),
        telemetry_writer=TelemetryWriter(log_dir=tmp_path / "tel"),
        llm_copilot_actions_fn=_mock_actions_llm,
        llm_plan_card_fn=_mock_plan_llm,
    )
    client = TestClient(app)

    # 1. Antes do teto: chamada Vertex funciona e contabiliza custo real > 0
    r_pre = client.post(
        "/v1/copilot-actions",
        json={"space_key": "PDTI", "question": "Mover PDTI-242 para Homologação"},
    )
    assert r_pre.status_code == 200
    assert r_pre.json()["engine_mode"] == "vertex"
    assert r_pre.json()["model"] == "vertex-gemini-2.5-flash"
    assert r_pre.json()["spend_24h"]["spend_24h_usd"] > 0.0
    assert llm_calls == ["copilot-actions"]

    # 2. Atinge o teto FinOps 24h (configura teto de $0.10 e registra gasto de $0.15)
    update_finops_config(0.10)
    record_spend("/v1/copilot-ask", "vertex-gemini-2.5-flash", 200000, 100000, 0.15)
    assert is_budget_exceeded() is True
    assert get_finops_status()["budget_exceeded"] is True

    llm_calls.clear()

    # 3. Todas as 4 rotas LLM devem pular Vertex e responder com model="n0-budget-cap", engine_mode="fallback_n0"
    r_actions = client.post(
        "/v1/copilot-actions",
        json={"space_key": "PDTI", "question": "Mover PDTI-242 para Homologação"},
    )
    assert r_actions.status_code == 200
    assert r_actions.json()["model"] == "n0-budget-cap"
    assert r_actions.json()["engine_mode"] == "fallback_n0"
    assert r_actions.json()["spend_24h"]["budget_exceeded"] is True
    assert len(r_actions.json()["proposed_actions"]) == 1

    r_plan = client.post(
        "/v1/plan-card",
        json={
            "space_key": "PDTI",
            "item_code": "PDTI-260",
            "title": "Exportador de Timesheet",
            "description": "Exportar horas mensais",
        },
    )
    assert r_plan.status_code == 200
    assert r_plan.json()["model"] == "n0-budget-cap"
    assert r_plan.json()["engine_mode"] == "fallback_n0"
    assert r_plan.json()["spend_24h"]["budget_exceeded"] is True

    r_wl = client.post(
        "/v1/justify-worklog",
        json={
            "space_key": "PDTI",
            "work_item_code": "PDTI-246",
            "allocated_hours": 2.0,
            "active_business_mins": 120,
            "comments": ["Entrega validada."],
        },
    )
    assert r_wl.status_code == 200
    assert r_wl.json()["model"] == "n0-budget-cap"
    assert r_wl.json()["engine_mode"] == "fallback_n0"

    r_cp = client.post(
        "/v1/copilot-ask",
        json={
            "space_key": "PDTI",
            "question": "Qual o status do PDTI-246?",
            "items_context": [{"code": "PDTI-246", "title": "IA"}],
        },
    )
    assert r_cp.status_code == 200
    assert r_cp.json()["model"] == "n0-budget-cap"
    assert r_cp.json()["engine_mode"] == "fallback_n0"

    # Zero chamadas pagas ao LLM após teto atingido!
    assert llm_calls == []
    # Fallback N0 tem custo zero
    assert estimate_cost_usd("n0-budget-cap", 10000, 5000, is_vertex=False) == 0.0
    assert estimate_cost_usd("vertex-gemini-2.5-flash", 1_000_000, 1_000_000, is_vertex=True) == pytest.approx(
        0.75, abs=1e-6
    )
