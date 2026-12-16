"""Motores cognitivos híbridos (Vertex AI + Fallback Determinístico N0 em PT-BR)
para as funcionalidades `harnaissance` F1 (`POST /v1/copilot-actions`) e F2 (`POST /v1/plan-card`).
"""

from __future__ import annotations

import json
import logging
import re
import time
import unicodedata
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, List, Literal, Optional, Sequence

from .finops import estimate_cost_usd, get_finops_summary, is_budget_exceeded, record_spend
from .guardrails import (
    extract_ticket_codes,
    mask_pii,
    mask_pii_list,
    sanitize_prompt_injection,
    validate_faithfulness,
)
from .synthesizer import (
    IMMUTABLE_SYSTEM_PREFIX,
    _invoke_gemini_structured,
    _normalize_context_item,
    resolve_llm_runtime,
    select_dual_plane_route,
    synthesize_copilot_deterministic,
)
from .telemetry import estimate_tokens

logger = logging.getLogger("ia_permatrack.harn_engine")

ActionType = Literal["create_item", "move_status", "assign_user"]
HarnEngineMode = Literal["vertex", "fallback_n0"]

MODEL_VERTEX_CONTRACT = "vertex-gemini-2.5-flash"
MODEL_N0_FALLBACK = "n0-deterministic-fallback"
MODEL_N0_BUDGET_CAP = "n0-budget-cap"

_VALID_ACTION_TYPES = {"create_item", "move_status", "assign_user"}
_VALID_PRIORITIES = {"low", "medium", "high", "critical"}

# --- Mapeamentos determinísticos PT-BR ---

_STATUS_KEYWORDS: tuple[tuple[str, str], ...] = (
    ("homologacao", "HOMOLOGACAO"),
    ("validacao", "HOMOLOGACAO"),
    ("revisao", "HOMOLOGACAO"),
    ("review", "HOMOLOGACAO"),
    ("uat", "HOMOLOGACAO"),
    ("desenvolvimento", "DESENVOLVIMENTO"),
    ("em andamento", "DESENVOLVIMENTO"),
    ("andamento", "DESENVOLVIMENTO"),
    ("in_progress", "DESENVOLVIMENTO"),
    ("in progress", "DESENVOLVIMENTO"),
    ("execucao", "DESENVOLVIMENTO"),
    ("progresso", "DESENVOLVIMENTO"),
    ("testes", "TESTE"),
    ("teste", "TESTE"),
    ("qa", "TESTE"),
    ("analise", "ANALISE"),
    ("refinamento", "ANALISE"),
    ("discovery", "ANALISE"),
    ("backlog", "BACKLOG"),
    ("a fazer", "TODO"),
    ("pendente", "TODO"),
    ("todo", "TODO"),
    ("to do", "TODO"),
    ("concluido", "DONE"),
    ("concluida", "DONE"),
    ("finalizado", "DONE"),
    ("finalizada", "DONE"),
    ("pronto", "DONE"),
    ("entregue", "DONE"),
    ("done", "DONE"),
    ("bloqueado", "BLOCKED"),
    ("bloqueada", "BLOCKED"),
    ("blocked", "BLOCKED"),
    ("impedido", "BLOCKED"),
    ("block", "BLOCKED"),
)

_AREA_TASK_LABELS: Dict[str, str] = {
    "marketing": "Planejamento criativo, comunicação e ativação",
    "dados": "Modelagem de dados, métricas e automação analítica",
    "comercial": "Estruturação comercial, prospecção e conversão",
    "ti": "Arquitetura técnica, integrações e sustentação",
    "infra": "Infraestrutura, segurança e observabilidade",
    "produto": "Especificação de produto e critérios de aceite",
    "financeiro": "Conciliação financeira e governança de custos",
    "operacoes": "Execução operacional e controle de SLA",
    "rh": "Alinhamento de equipe, capacitação e comunicação interna",
    "juridico": "Revisão regulatória, contratos e conformidade LGPD",
}

_CREATE_VERBS_RE = re.compile(
    r"\b(crie|criar|cria|abra|abrir|gere|gerar|monte|montar|cadastre|cadastrar|"
    r"adicione|adicionar|estruture|estruturar|planeje|planejar|novo|nova)\b",
    re.IGNORECASE,
)
_MOVE_VERBS_RE = re.compile(
    r"\b(mover|mova|move|mudar|mude|passar|passe|colocar|coloque|alterar|altere|"
    r"avancar|avance|enviar|envie|levar|leve|bloquear|bloqueie|concluir|conclua|"
    r"finalizar|finalize)\b",
    re.IGNORECASE,
)
_ASSIGN_VERBS_RE = re.compile(
    r"\b(atribuir|atribua|alocar|aloque|designar|designe|delegar|delegue|assign|"
    r"reatribuir|reatribua|responsavel)\b",
    re.IGNORECASE,
)

_MULTI_CLAUSE_SPLIT_RE = re.compile(
    r"(?:;|\n|\s+e\s+(?=(?:mover|mova|move|mudar|mude|atribuir|atribua|alocar|aloque|"
    r"designar|designe|delegar|delegue|bloquear|bloqueie|concluir|conclua|finalizar|finalize)\b))",
    re.IGNORECASE,
)

_COPILOT_ACTIONS_JSON_SCHEMA: Dict[str, Any] = {
    "type": "object",
    "properties": {
        "answer_markdown": {"type": "string"},
        "proposed_actions": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "id": {"type": "string"},
                    "action_type": {"type": "string"},
                    "space_key": {"type": "string"},
                    "title": {"type": "string"},
                    "description": {"type": "string"},
                    "item_type": {"type": "string"},
                    "priority": {"type": "string"},
                    "status": {"type": "string"},
                    "area": {"type": "string"},
                    "assignee_id": {"type": "string"},
                    "assignee_name": {"type": "string"},
                    "parent_ref": {"type": "string"},
                    "item_code": {"type": "string"},
                    "due_date": {"type": "string"},
                    "estimated_hours": {"type": "number"},
                    "reason": {"type": "string"},
                },
                "required": ["id", "action_type", "space_key", "title", "reason"],
            },
        },
        "questions": {"type": "array", "items": {"type": "string"}},
    },
    "required": ["answer_markdown", "proposed_actions", "questions"],
}

_PLAN_CARD_JSON_SCHEMA: Dict[str, Any] = {
    "type": "object",
    "properties": {
        "refined_description": {"type": "string"},
        "acceptance_criteria": {"type": "array", "items": {"type": "string"}},
        "clarifying_questions": {"type": "array", "items": {"type": "string"}},
        "suggested_subtasks": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "title": {"type": "string"},
                    "item_type": {"type": "string"},
                    "priority": {"type": "string"},
                    "estimated_hours": {"type": "number"},
                    "area": {"type": "string"},
                },
                "required": ["title", "item_type", "priority", "estimated_hours", "area"],
            },
        },
        "suggested_touches": {"type": "array", "items": {"type": "string"}},
    },
    "required": [
        "refined_description",
        "acceptance_criteria",
        "clarifying_questions",
        "suggested_subtasks",
        "suggested_touches",
    ],
}


def _strip_accents(text: str) -> str:
    if not text:
        return ""
    decomposed = unicodedata.normalize("NFD", text)
    return "".join(ch for ch in decomposed if unicodedata.category(ch) != "Mn")


def _norm_key(text: str) -> str:
    return re.sub(r"\s+", " ", _strip_accents(text or "").strip().lower())


def _match_user(
    candidate: str,
    users_context: Sequence[Dict[str, Any]],
) -> tuple[str, str, bool]:
    """Resolve `(assignee_id, assignee_name, found_in_context)` a partir de nome ou ID."""
    clean_cand = candidate.strip().strip(".,;:!?\"'")
    if not clean_cand:
        return "", "", False
    cand_norm = _norm_key(clean_cand)
    if not cand_norm:
        return "", "", False

    # 1. Match exato por ID ou nome completo
    for u in users_context:
        uid = str(u.get("id") or u.get("user_id") or "").strip()
        uname = str(u.get("name") or u.get("display_name") or "").strip()
        if uid and _norm_key(uid) == cand_norm:
            return uid, uname or uid, True
        if uname and _norm_key(uname) == cand_norm:
            return uid, uname, True

    # 2. Match por primeiro nome ou substring de token
    for u in users_context:
        uid = str(u.get("id") or u.get("user_id") or "").strip()
        uname = str(u.get("name") or u.get("display_name") or "").strip()
        uname_norm = _norm_key(uname)
        tokens = uname_norm.split()
        if tokens and (cand_norm == tokens[0] or cand_norm in tokens or uname_norm.startswith(cand_norm)):
            return uid, uname, True

    return "", clean_cand, False


def _match_user_by_area(
    area: str,
    users_context: Sequence[Dict[str, Any]],
) -> tuple[str, str]:
    """Sugere o primeiro usuário de `users_context` cuja área corresponda a `area`."""
    area_norm = _norm_key(area)
    if not area_norm:
        return "", ""
    for u in users_context:
        u_area = _norm_key(str(u.get("area") or ""))
        if not u_area:
            continue
        if u_area == area_norm or area_norm in u_area or u_area in area_norm:
            uid = str(u.get("id") or u.get("user_id") or "").strip()
            uname = str(u.get("name") or u.get("display_name") or "").strip()
            return uid, uname
    return "", ""


def _resolve_area_name(raw_area: str, areas_context: Sequence[str]) -> str:
    """Resolve uma área citada pelo usuário contra `areas_context` (ex.: 'Dados' -> 'Dados & IA')."""
    cleaned = raw_area.strip().strip(".,;:!?\"'")
    if not cleaned:
        return ""
    norm = _norm_key(cleaned)
    for canonical in areas_context:
        c_norm = _norm_key(canonical)
        if c_norm == norm:
            return canonical
    for canonical in areas_context:
        c_norm = _norm_key(canonical)
        c_tokens = [t for t in re.split(r"[\s&/,-]+", c_norm) if t]
        if norm in c_tokens or norm in c_norm or c_norm in norm:
            return canonical
    return cleaned


def _extract_target_status(text: str) -> Optional[str]:
    norm = _norm_key(text)
    for kw, canonical in _STATUS_KEYWORDS:
        if re.search(rf"(?<![a-z0-9_]){re.escape(kw)}(?![a-z0-9_])", norm):
            return canonical
    if re.search(r"\b(bloquear|bloqueie)\b", norm):
        return "BLOCKED"
    if re.search(r"\b(concluir|conclua|finalizar|finalize)\b", norm):
        return "DONE"
    return None


def _extract_areas_from_question(
    question: str,
    areas_context: Sequence[str],
) -> List[str]:
    """Extrai áreas mencionadas em pedidos como '...para Marketing, Dados e Comercial'."""
    found: List[str] = []
    seen: set[str] = set()

    def _add(area_name: str) -> None:
        resolved = _resolve_area_name(area_name, areas_context)
        if not resolved:
            return
        k = _norm_key(resolved)
        if k not in seen:
            seen.add(k)
            found.append(resolved)

    # 1. Procura cláusula explícita após "para (as áreas|os times)?" / "nas áreas" / "entre"
    m = re.search(
        r"(?i)(?:\bpara\s+(?:as\s+[áa]reas?\s*(?:de\s+)?|os\s+times?\s*(?:de\s+)?|a\s+[áa]rea\s*(?:de\s+)?)?|"
        r"\bnas?\s+[áa]reas?\s*(?:de\s+)?|\bentre\s+(?:as\s+[áa]reas?\s*(?:de\s+)?)?)(.+)$",
        question.strip(),
    )
    if m:
        tail = m.group(1).strip().rstrip(".!?")
        # Remove sufixos como "no espaço PDTI", "com prioridade alta", "até 2026-12-30"
        tail = re.split(
            r"(?i)\s+(?:no\s+espa[çc]o|com\s+prioridade|at[ée]\s+\d|para\s+o\s+dia|com\s+prazo)\b",
            tail,
            maxsplit=1,
        )[0].strip()
        # Preserva "&" (ex: "Dados & IA") e quebra em ",", ";", "/" ou " e "
        parts = re.split(r"\s*(?:,|;|/|\be\b)\s*", tail)
        for p in parts:
            cleaned = re.sub(r"(?i)^(?:a|o|as|os|de|da|do|das|dos)\s+", "", p.strip()).strip()
            if cleaned and len(cleaned) <= 45 and not extract_ticket_codes(cleaned):
                _add(cleaned)

    # 2. Fallback: busca ocorrências diretas de `areas_context` no texto inteiro
    if not found and areas_context:
        q_norm = _norm_key(question)
        for canonical in areas_context:
            c_norm = _norm_key(canonical)
            c_tokens = [t for t in re.split(r"[\s&/,-]+", c_norm) if len(t) >= 3]
            if c_norm in q_norm or any(
                re.search(rf"\b{re.escape(tok)}\b", q_norm) for tok in c_tokens
            ):
                _add(canonical)

    return found


def _extract_priority(text: str, default: str = "medium") -> str:
    norm = _norm_key(text)
    if any(k in norm for k in ("critica", "critico", "critical", "urgente", "p0")):
        return "critical"
    if any(k in norm for k in ("alta", "alto", "high", "prioritario", "p1")):
        return "high"
    if any(k in norm for k in ("baixa", "baixo", "low", "p3")):
        return "low"
    return default


def _extract_due_date(text: str) -> str:
    m = re.search(r"\b(20\d{2}-\d{2}-\d{2})\b", text or "")
    return m.group(1) if m else ""


def _area_subtitle(area: str) -> str:
    norm = _norm_key(area)
    for prefix, label in _AREA_TASK_LABELS.items():
        if prefix in norm:
            return label
    return f"Execução e entregas da área {area}"


@dataclass(frozen=True)
class ProposedActionItem:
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

    def to_dict(self) -> Dict[str, Any]:
        return {
            "id": self.id,
            "action_type": self.action_type,
            "space_key": self.space_key,
            "title": self.title,
            "description": self.description,
            "item_type": self.item_type,
            "priority": self.priority,
            "status": self.status,
            "area": self.area,
            "assignee_id": self.assignee_id,
            "assignee_name": self.assignee_name,
            "parent_ref": self.parent_ref,
            "item_code": self.item_code,
            "due_date": self.due_date,
            "estimated_hours": self.estimated_hours,
            "reason": self.reason,
        }


@dataclass(frozen=True)
class CopilotActionsOutcome:
    answer_markdown: str
    cited_codes: List[str]
    proposed_actions: List[ProposedActionItem]
    questions: List[str]
    model: str
    engine_mode: HarnEngineMode
    latency_ms: int
    spend_24h: Dict[str, Any]
    input_tokens: int = 0
    output_tokens: int = 0
    pii_masked: bool = False
    pii_redactions_count: int = 0
    faithfulness_passed: bool = True
    hallucinated_codes_blocked: List[str] = field(default_factory=list)


@dataclass(frozen=True)
class SuggestedSubtaskItem:
    title: str
    item_type: str
    priority: str
    estimated_hours: float
    area: str

    def to_dict(self) -> Dict[str, Any]:
        return {
            "title": self.title,
            "item_type": self.item_type,
            "priority": self.priority,
            "estimated_hours": self.estimated_hours,
            "area": self.area,
        }


@dataclass(frozen=True)
class PlanCardOutcome:
    refined_description: str
    acceptance_criteria: List[str]
    clarifying_questions: List[str]
    suggested_subtasks: List[SuggestedSubtaskItem]
    suggested_touches: List[str]
    model: str
    engine_mode: HarnEngineMode
    latency_ms: int
    spend_24h: Dict[str, Any]
    input_tokens: int = 0
    output_tokens: int = 0
    pii_masked: bool = False
    pii_redactions_count: int = 0


def _parse_single_clause_n0(
    clause: str,
    *,
    default_space: str,
    items_by_code: Dict[str, Dict[str, Any]],
    users_context: Sequence[Dict[str, Any]],
    areas_context: Sequence[str],
    next_id_fn: Callable[[], str],
) -> tuple[List[ProposedActionItem], List[str]]:
    """Interpreta uma cláusula de ação em PT-BR retornando `(actions, questions)`."""
    actions: List[ProposedActionItem] = []
    questions: List[str] = []
    norm = _norm_key(clause)
    codes = extract_ticket_codes(clause)
    due_date = _extract_due_date(clause)

    # --- A. INTENÇÃO DE CRIAÇÃO (Épico + Tasks ou Card único) ---
    is_create = bool(_CREATE_VERBS_RE.search(norm)) and bool(
        re.search(
            r"\b(epico|epic|tarefa|tarefas|task|tasks|card|cards|subtarefa|subtarefas|"
            r"story|historia|bug|iniciativa|projeto)\b",
            norm,
        )
    )
    if is_create:
        has_epic = bool(re.search(r"\b(epico|epic|iniciativa|projeto)\b", norm))
        has_breakdown = bool(
            re.search(
                r"\b(quebre|quebrar|divida|dividir|subtarefas?|tarefas|tasks|cards|entregas)\b",
                norm,
            )
        )
        count_match = re.search(
            r"\b(\d+)\s*(?:tarefas?|tasks?|cards?|subtarefas?|entregas?|itens?)\b",
            norm,
        )
        requested_count = int(count_match.group(1)) if count_match else 0
        if requested_count > 12:
            requested_count = 12

        # Extrai título principal (entre aspas ou após palavra-chave)
        quoted = re.search(r'["“\'`]([^"”\'`]{2,120})["”\'`]', clause)
        raw_title = ""
        if quoted:
            raw_title = quoted.group(1).strip()
        else:
            m_title = re.search(
                r"(?i)\b(?:[eé]pico|epic|iniciativa|projeto|tarefa|task|card|story|hist[óo]ria|bug|subtarefa)\s+"
                r"(?:chamado\s+|chamada\s+|de\s+|sobre\s+)?(.+?)"
                r"(?=\s+(?:e\s+(?:quebre|quebrar|divida|dividir|crie|criar|gere|gerar|adicione|adicionar)|"
                r"com\s+\d+\s+(?:tarefas?|tasks?|cards?|subtarefas?)|"
                r"em\s+\d+\s+(?:tarefas?|tasks?|cards?|subtarefas?)|"
                r"para\s+(?:as\s+[áa]reas?|os\s+times?|a\s+[áa]rea|[A-ZÁÉÍÓÚÂÊÔÃÕÇ])|"
                r"no\s+espa[çc]o|com\s+prioridade|at[ée]\s+20\d{2})|[.;!?]|$)",
                clause.strip(),
            )
            if m_title:
                raw_title = m_title.group(1).strip()

        raw_title = re.sub(r"(?i)^(?:o|a|um|uma|de|da|do)\s+", "", raw_title).strip(" -:")
        if len(raw_title) < 2 or _norm_key(raw_title) in ("nova", "novo", "tarefa", "card", "epico"):
            questions.append(
                "Qual deve ser o título principal, objetivo e área responsável do item a criar?"
            )
            return actions, questions

        areas = _extract_areas_from_question(clause, areas_context)
        prio = _extract_priority(clause, default="high" if has_epic else "medium")

        if has_epic:
            epic_id = next_id_fn()
            # Decide quantas tarefas filhas gerar
            child_areas: List[str] = []
            if has_breakdown or requested_count > 0 or len(areas) >= 2:
                target_n = max(requested_count, len(areas)) if (requested_count or areas) else 3
                if areas:
                    for idx in range(target_n):
                        child_areas.append(areas[idx % len(areas)])
                else:
                    fallback_areas = list(areas_context) if areas_context else ["Geral"]
                    for idx in range(target_n):
                        child_areas.append(fallback_areas[idx % len(fallback_areas)])

            epic_hours = float(max(8, len(child_areas) * 8)) if child_areas else 16.0
            epic_area = child_areas[0] if child_areas else (areas[0] if areas else "")
            epic_assignee_id, epic_assignee_name = _match_user_by_area(epic_area, users_context)

            actions.append(
                ProposedActionItem(
                    id=epic_id,
                    action_type="create_item",
                    space_key=default_space,
                    title=f"{raw_title} — Coordenação Geral" if child_areas else raw_title,
                    description=(
                        f"Épico estruturado via Copiloto Agêntico para coordenar {raw_title}"
                        + (
                            f" integrando as áreas: {', '.join(dict.fromkeys(child_areas))}."
                            if child_areas
                            else "."
                        )
                    ),
                    item_type="Epic",
                    priority=prio,
                    status="BACKLOG",
                    area=epic_area,
                    assignee_id=epic_assignee_id,
                    assignee_name=epic_assignee_name,
                    parent_ref="",
                    item_code="",
                    due_date=due_date,
                    estimated_hours=epic_hours,
                    reason="Organiza a iniciativa principal e consolida a rastreabilidade das entregas filhas.",
                )
            )

            phase_titles = [
                "Especificação, escopo e alinhamento",
                "Implementação e entrega operacional",
                "Validação, métricas e homologação",
                "Rollout, documentação e acompanhamento",
            ]
            seen_area_count: Dict[str, int] = {}
            for idx, area_name in enumerate(child_areas):
                seen_area_count[area_name] = seen_area_count.get(area_name, 0) + 1
                occurrence = seen_area_count[area_name]
                if len(set(child_areas)) == len(child_areas):
                    task_title = f"{raw_title} — {area_name}: {_area_subtitle(area_name)}"
                else:
                    phase = phase_titles[idx % len(phase_titles)]
                    suffix = f" ({occurrence})" if occurrence > 1 else ""
                    task_title = f"{raw_title} — {phase} [{area_name}{suffix}]"

                uid, uname = _match_user_by_area(area_name, users_context)
                actions.append(
                    ProposedActionItem(
                        id=next_id_fn(),
                        action_type="create_item",
                        space_key=default_space,
                        title=task_title,
                        description=(
                            f"Tarefa vinculada ao épico '{raw_title}' sob responsabilidade da área {area_name}."
                        ),
                        item_type="Task",
                        priority="high" if idx == 0 else "medium",
                        status="BACKLOG",
                        area=area_name,
                        assignee_id=uid,
                        assignee_name=uname,
                        parent_ref=epic_id,
                        item_code="",
                        due_date=due_date,
                        estimated_hours=8.0,
                        reason=f"Entrega dedicada da área {area_name} vinculada ao épico {raw_title}.",
                    )
                )
            return actions, questions

        # Criação de item único (Task / Bug / Story / Sub-task)
        item_type = "Task"
        if re.search(r"\bbug\b", norm):
            item_type = "Bug"
        elif re.search(r"\b(story|historia)\b", norm):
            item_type = "Story"
        elif re.search(r"\bsubtarefa\b", norm):
            item_type = "Sub-task"

        area_single = areas[0] if areas else (areas_context[0] if areas_context else "")
        uid, uname = _match_user_by_area(area_single, users_context)
        # Checa se um usuário específico foi mencionado após "para"
        m_user = re.search(r"(?i)\bpara\s+([A-ZÁÉÍÓÚÂÊÔÃÕÇa-záéíóúâêôãõç\s]{2,40})$", clause.strip().rstrip(".!?"))
        if m_user:
            cand_id, cand_name, found_u = _match_user(m_user.group(1), users_context)
            if found_u:
                uid, uname = cand_id, cand_name
                if len(areas) == 1 and _norm_key(areas[0]) == _norm_key(m_user.group(1)):
                    area_single = areas_context[0] if areas_context else ""

        actions.append(
            ProposedActionItem(
                id=next_id_fn(),
                action_type="create_item",
                space_key=default_space,
                title=raw_title,
                description=f"{item_type} criada via Copiloto Agêntico no espaço {default_space}.",
                item_type=item_type,
                priority=prio,
                status="BACKLOG",
                area=area_single,
                assignee_id=uid,
                assignee_name=uname,
                parent_ref=codes[0] if (codes and item_type == "Sub-task") else "",
                item_code="",
                due_date=due_date,
                estimated_hours=4.0,
                reason=f"Criação de {item_type} solicitada via Copiloto Agêntico.",
            )
        )
        return actions, questions

    # --- B. INTENÇÃO DE ATRIBUIÇÃO DE RESPONSÁVEL (`assign_user`) ---
    has_assign_verb = bool(_ASSIGN_VERBS_RE.search(norm))
    target_status_probe = _extract_target_status(clause)
    # "Passar PDTI-260 para Yuri" (quando não é um status conhecido) também é assign_user
    is_pass_to_person = bool(
        re.search(r"\b(passar|passe|enviar|envie|mover|mova)\b", norm)
        and target_status_probe is None
        and re.search(r"\bpara\s+[a-z]", norm)
    )
    if has_assign_verb or is_pass_to_person:
        if not codes:
            questions.append(
                "Qual código de card (ex.: PDTI-260) você deseja atribuir a um responsável?"
            )
            return actions, questions

        m_target = re.search(
            r"(?i)(?:\bpara\s+(?:o|a)?\s*|\bao\s+|\b[àa]\s+|\brespons[áa]vel\s*[:=]?\s*)(.+)$",
            clause.strip().rstrip(".!?"),
        )
        raw_person = m_target.group(1).strip() if m_target else ""
        # Remove eventuais códigos de ticket no trecho extraído
        raw_person = re.sub(r"\b[A-Z]{2,10}-\d{1,6}\b", "", raw_person).strip(" -:,.")
        if not raw_person:
            questions.append(
                f"Para qual colaborador deseja atribuir {', '.join(codes)}?"
            )
            return actions, questions

        uid, uname, found_u = _match_user(raw_person, users_context)
        if users_context and not found_u:
            questions.append(
                f"Colaborador '{raw_person}' não localizado exatamente na lista de membros do espaço; confirme o responsável antes de aplicar."
            )

        for code in codes:
            ctx_item = items_by_code.get(code, {})
            item_space = code.split("-", 1)[0] if "-" in code else default_space
            actions.append(
                ProposedActionItem(
                    id=next_id_fn(),
                    action_type="assign_user",
                    space_key=item_space or default_space,
                    title=str(ctx_item.get("title") or f"Atribuir {code} para {uname}"),
                    description="",
                    item_type=str(ctx_item.get("item_type") or "Task"),
                    priority="medium",
                    status=str(ctx_item.get("status") or ""),
                    area=str(ctx_item.get("area") or ""),
                    assignee_id=uid,
                    assignee_name=uname,
                    parent_ref="",
                    item_code=code,
                    due_date=due_date,
                    estimated_hours=0.0,
                    reason=f"Reatribuição do card {code} para {uname}.",
                )
            )
        return actions, questions

    # --- C. INTENÇÃO DE MOVIMENTAÇÃO DE STATUS (`move_status`) ---
    if _MOVE_VERBS_RE.search(norm) or (codes and target_status_probe is not None):
        if not codes:
            status_hint = target_status_probe or "o status desejado"
            questions.append(
                f"Qual código de card (ex.: PDTI-242) deve ser movido para {status_hint}?"
            )
            return actions, questions
        if not target_status_probe:
            questions.append(
                f"Para qual status deseja mover {', '.join(codes)} "
                "(BACKLOG, TODO, ANALISE, DESENVOLVIMENTO, TESTE, HOMOLOGACAO, DONE ou BLOCKED)?"
            )
            return actions, questions

        for code in codes:
            ctx_item = items_by_code.get(code, {})
            item_space = code.split("-", 1)[0] if "-" in code else default_space
            actions.append(
                ProposedActionItem(
                    id=next_id_fn(),
                    action_type="move_status",
                    space_key=item_space or default_space,
                    title=str(ctx_item.get("title") or f"Mover {code} para {target_status_probe}"),
                    description="",
                    item_type=str(ctx_item.get("item_type") or "Task"),
                    priority="medium",
                    status=target_status_probe,
                    area=str(ctx_item.get("area") or ""),
                    assignee_id="",
                    assignee_name="",
                    parent_ref="",
                    item_code=code,
                    due_date=due_date,
                    estimated_hours=0.0,
                    reason=f"Transição de status do card {code} para {target_status_probe}.",
                )
            )
        return actions, questions

    return actions, questions


def synthesize_copilot_actions_deterministic(
    *,
    space_key: str,
    question: str,
    normalized_items: Sequence[Dict[str, Any]],
    users_context: Sequence[Dict[str, Any]],
    areas_context: Sequence[str],
) -> tuple[str, List[ProposedActionItem], List[str]]:
    """Motor determinístico N0 em PT-BR para geração de ações propostas com confirmação humana."""
    space = (space_key or "PDTI").strip().upper()
    items_by_code = {it["code"]: it for it in normalized_items if it.get("code")}

    counter = 0

    def _next_id() -> str:
        nonlocal counter
        counter += 1
        return f"act_{counter}"

    clauses = [c.strip() for c in _MULTI_CLAUSE_SPLIT_RE.split(question or "") if c and c.strip()]
    if not clauses:
        clauses = [question or ""]

    all_actions: List[ProposedActionItem] = []
    all_questions: List[str] = []

    for clause in clauses:
        act_list, q_list = _parse_single_clause_n0(
            clause,
            default_space=space,
            items_by_code=items_by_code,
            users_context=users_context,
            areas_context=areas_context,
            next_id_fn=_next_id,
        )
        all_actions.extend(act_list)
        for q in q_list:
            if q not in all_questions:
                all_questions.append(q)

    if all_actions:
        lines = [
            f"### Plano de Ações Propostas — Espaço `{space}`",
            "",
            f"Estruturei **{len(all_actions)} ação(ões)** prontas para revisão e confirmação humana:",
            "",
        ]
        for act in all_actions:
            if act.action_type == "create_item":
                parent_note = f" · vínculo: `{act.parent_ref}`" if act.parent_ref else ""
                area_note = f" · área: `{act.area}`" if act.area else ""
                assignee_note = f" · sugestão: **{act.assignee_name}**" if act.assignee_name else ""
                lines.append(
                    f"- **`{act.id}`** (`create_item` · `{act.item_type}`): **{act.title}**"
                    f"{area_note}{parent_note}{assignee_note} (`{act.estimated_hours:.0f}h`, prioridade `{act.priority}`)"
                )
            elif act.action_type == "move_status":
                lines.append(
                    f"- **`{act.id}`** (`move_status`): Mover **{act.item_code}** para `{act.status}`."
                )
            elif act.action_type == "assign_user":
                lines.append(
                    f"- **`{act.id}`** (`assign_user`): Atribuir **{act.item_code}** para **{act.assignee_name}**."
                )
        if all_questions:
            lines.append("")
            lines.append("#### Pontos para confirmação")
            for q in all_questions:
                lines.append(f"- {q}")
        answer_md = "\n".join(lines).strip()
    elif all_questions:
        lines = [
            f"### Clarificação Necessária — Espaço `{space}`",
            "",
            "Antes de montar o lote de ações no board, preciso confirmar:",
            "",
        ]
        for q in all_questions:
            lines.append(f"- {q}")
        answer_md = "\n".join(lines).strip()
    else:
        answer_md = synthesize_copilot_deterministic(
            space_key=space,
            question=question,
            normalized_items=normalized_items,
        )

    return answer_md, all_actions, all_questions


def _extract_touches_deterministic(title: str, description: str, item_code: str = "") -> List[str]:
    """Extrai recursos técnicos tocados (backticks, caminhos, símbolos snake_case/CamelCase)."""
    combined = f"{title}\n{description}"
    found: List[str] = []
    seen: set[str] = set()

    def _add(token: str) -> None:
        cleaned = token.strip().strip("`'\".,;:()[]{}<>")
        if not cleaned or len(cleaned) < 3 or len(cleaned) > 80:
            return
        low = cleaned.lower()
        if low in ("http", "https", "json", "html", "true", "false", "none", "null"):
            return
        if item_code and cleaned.upper() == item_code.strip().upper():
            return
        if low not in seen:
            seen.add(low)
            found.append(cleaned)

    # 1. Backticks
    for m in re.finditer(r"`([^`]{2,80})`", combined):
        _add(m.group(1))

    # 2. Caminhos com / ou extensões técnicas conhecidas
    for m in re.finditer(
        r"(?<![A-Za-z0-9_])([A-Za-z0-9_.-]+/[A-Za-z0-9_./-]+|[A-Za-z0-9_-]+\.(?:py|go|ts|tsx|js|sql|yaml|yml|json|md|csv|xlsx))\b",
        combined,
    ):
        _add(m.group(1))

    # 3. Identificadores snake_case técnicos
    for m in re.finditer(r"\b([a-z][a-z0-9]*(?:_[a-z0-9]+)+)\b", combined):
        _add(m.group(1))

    # 4. Identificadores CamelCase (ex.: WorkItem, PermaTrack)
    for m in re.finditer(r"\b([A-Z][a-z0-9]+[A-Z][A-Za-z0-9]+)\b", combined):
        _add(m.group(1))

    # 5. Referências cruzadas de domínio quando não houver símbolos explícitos
    norm = _norm_key(combined)
    if any(k in norm for k in ("timesheet", "worklog", "apontamento", "horas mensais")):
        _add("permatrack_worklogs")
        if any(k in norm for k in ("export", "relatorio", "csv", "xlsx")):
            _add("export_timesheet")
    if any(k in norm for k in ("webhook", "github", "pull request", "agent run")):
        _add("issue_activity_ledger")
        _add("webhook_agent_run")
    if any(k in norm for k in ("dbt", "bigquery", "lakehouse", "gold", "silver")):
        _add("dbt_models")
    if any(k in norm for k in ("finops", "custo", "budget", "teto")):
        _add("spend_ledger.jsonl")

    if not found:
        # Gera slug limpo a partir das palavras-chave do título
        words = [
            w
            for w in re.findall(r"[a-z0-9]+", _norm_key(title))
            if len(w) >= 3 and w not in ("para", "com", "dos", "das", "que", "uma", "por", "sobre")
        ]
        if words:
            _add("_".join(words[:3]))

    return found[:8]


def synthesize_plan_card_deterministic(
    *,
    space_key: str,
    item_code: str,
    title: str,
    description: str,
    item_type: str,
    area: str,
    existing_subtasks: Sequence[str],
    available_areas: Sequence[str],
) -> tuple[str, List[str], List[str], List[SuggestedSubtaskItem], List[str]]:
    """Planejador determinístico N0 para `POST /v1/plan-card`."""
    space = (space_key or "PDTI").strip().upper()
    code_label = item_code.strip().upper() if item_code else f"{space}-CARD"
    clean_title = title.strip() or "Card sem título"
    clean_desc = description.strip()
    primary_area = area.strip() or (available_areas[0] if available_areas else "Geral")
    child_type = "Task" if _norm_key(item_type) in ("epic", "epico") else "Sub-task"

    touches = _extract_touches_deterministic(clean_title, clean_desc, item_code=code_label)
    norm_all = _norm_key(f"{clean_title} {clean_desc}")

    is_export_timesheet = any(
        k in norm_all for k in ("timesheet", "worklog", "export", "horas", "relatorio", "csv", "xlsx")
    )
    is_data_pipeline = any(
        k in norm_all for k in ("dbt", "bigquery", "sql", "pipeline", "etl", "lakehouse", "dados")
    )
    is_api_security = any(
        k in norm_all for k in ("api", "endpoint", "webhook", "auth", "oidc", "jwks", "permissao", "rbac")
    )

    touches_md = ", ".join(f"`{t}`" for t in touches) if touches else "_a definir na especificação_"
    refined_description = (
        f"### Objetivo\n"
        f"Entregar **{clean_title}** (`{code_label}` · espaço `{space}` · área `{primary_area}`) "
        f"com rastreabilidade operacional e aderência aos critérios de governança.\n\n"
        f"### Contexto & Escopo\n"
        f"{clean_desc if clean_desc else 'Descrição inicial enxuta; escopo estruturado a partir do título do card.'}\n\n"
        f"### Recursos & Superfícies Tocadas\n"
        f"{touches_md}\n\n"
        f"### Diretrizes de Execução (`N0`)\n"
        f"- Respeitar isolamento Zero-Trust por espaço (`{space}`) e trilha de auditoria.\n"
        f"- Garantir testes automatizados e plano simples de rollback antes de concluir."
    )

    # Critérios de aceite (3-5 itens verificáveis)
    if is_export_timesheet:
        acceptance_criteria = [
            "Exportação de dados (CSV/XLSX) reconciliada 100% com `permatrack_worklogs`, sem divergência de horas N0.",
            f"Validação estrita de permissão por espaço `{space}` retornando HTTP 403 para acessos fora do escopo.",
            "Filtros por período, responsável e status de aprovação funcionando e cobertos por testes automatizados.",
            "Mascara/proteção de PII (LGPD) e auditoria do download registradas no ledger de atividade.",
        ]
    elif is_data_pipeline:
        acceptance_criteria = [
            "Transformações SQL/dbt executadas sem duplicidade de chaves primárias e com testes de schema verdes.",
            "Linhagem de origem/destino e freshness documentados e validados em ambiente de homologação.",
            "Volume processado e custo estimado (FinOps) dentro da faixa acordada para o espaço.",
            f"Governança de acesso validada para o espaço `{space}` sem exposição indevida de PII.",
        ]
    elif is_api_security:
        acceptance_criteria = [
            "Contrato HTTP (payload, status codes 200/403/422) validado contra a especificação oficial.",
            f"Autenticação e autorização por espaço `{space}` verificadas com casos positivos e negativos.",
            "Testes unitários e de integração executando com 100% de aprovação e sem regressões.",
            "Telemetria estruturada e tratamento de erros determinísticos ativos em produção/sandbox.",
        ]
    else:
        acceptance_criteria = [
            f"Entrega funcional de '{clean_title}' validada ponta a ponta em homologação.",
            f"Isolamento de permissão e conformidade operacional verificados no espaço `{space}`.",
            "Testes automatizados / checklist de QA executados com 100% de aprovação sem regressões.",
            "Documentação operacional e critérios de rollback registrados no card antes do fechamento.",
        ]

    # Perguntas de clarificação quando a descrição é curta/vaga
    clarifying_questions: List[str] = []
    if len(clean_desc) < 100:
        if is_export_timesheet:
            clarifying_questions = [
                "O export deve incluir apenas horas aprovadas pelo gestor ou também rascunhos confirmados?",
                "Qual formato prioritário para esta entrega (CSV, XLSX ou ambos) e há layout padrão do financeiro?",
                "Existe data limite fechada ou janela de fechamento mensal que define o SLA do card?",
            ]
        elif is_data_pipeline:
            clarifying_questions = [
                "Qual a frequência de atualização esperada (D-1, horária ou tempo real) e o SLA de freshness?",
                "Há dependências de permissões IAM ou tabelas upstream ainda não liberadas?",
            ]
        elif is_api_security:
            clarifying_questions = [
                "Quais perfis de usuário (viewer, user, admin) devem ter permissão de chamada nesta rota?",
                "É necessário manter retrocompatibilidade com clientes existentes ou existe contrato de migração?",
            ]
        else:
            clarifying_questions = [
                f"Qual o resultado mensurável esperado para considerar '{clean_title}' concluído?",
                "Há dependências externas, integrações ou prazo fixo com stakeholders que precisam constar no SLA?",
            ]

    # Subtarefas sugeridas (3-4 itens práticos sem duplicar `existing_subtasks`)
    existing_norm = {_norm_key(s) for s in existing_subtasks if s and s.strip()}

    if is_export_timesheet:
        raw_subtasks = [
            ("Definir schema de exportação, colunas auditáveis e regras de arredondamento N0", "high", 2.0),
            (f"Implementar extrator e geração de arquivo para {clean_title[:48]}", "high", 6.0),
            ("Validar autorização Zero-Trust por espaço (HTTP 403) e máscara LGPD", "high", 3.0),
            ("Escrever testes automatizados de reconciliação e homologar com stakeholders", "medium", 3.0),
        ]
    elif is_data_pipeline:
        raw_subtasks = [
            ("Mapear tabelas fonte, contrato de colunas e regras de qualidade", "high", 3.0),
            (f"Implementar pipeline/modelo principal — {clean_title[:48]}", "high", 8.0),
            ("Adicionar testes de integridade, unicidade e volume em homologação", "medium", 4.0),
            ("Configurar observabilidade de freshness, custos FinOps e documentação", "medium", 2.0),
        ]
    elif is_api_security:
        raw_subtasks = [
            ("Especificar contrato JSON, códigos de erro e matriz de permissões", "high", 2.0),
            (f"Implementar handler, validações e guardrails — {clean_title[:48]}", "high", 6.0),
            ("Criar suíte de testes unitários e cenários adversariais (403/422)", "high", 4.0),
            ("Instrumentar telemetria, logs estruturados e atualizar documentação", "medium", 2.0),
        ]
    else:
        raw_subtasks = [
            (f"Detalhar especificação técnica e critérios de aceite — {clean_title[:45]}", "high", 2.0),
            (f"Executar implementação principal — {clean_title[:48]}", "high", 6.0),
            ("Validar testes automatizados, casos de borda e homologação QA", "medium", 4.0),
            ("Publicar documentação operacional e checklist de rollout", "low", 2.0),
        ]

    suggested_subtasks: List[SuggestedSubtaskItem] = []
    for st_title, st_prio, st_hours in raw_subtasks:
        if _norm_key(st_title) in existing_norm:
            continue
        suggested_subtasks.append(
            SuggestedSubtaskItem(
                title=st_title,
                item_type=child_type,
                priority=st_prio,
                estimated_hours=st_hours,
                area=primary_area,
            )
        )

    return (
        refined_description,
        acceptance_criteria,
        clarifying_questions,
        suggested_subtasks,
        touches,
    )


def run_copilot_actions(
    *,
    space_key: str,
    question: str,
    items_context: Sequence[Any],
    users_context: Sequence[Dict[str, Any]],
    areas_context: Sequence[str],
    llm_fn: Optional[Callable[..., tuple[Dict[str, Any], int, int]]] = None,
) -> CopilotActionsOutcome:
    """Executa F1 (`POST /v1/copilot-actions`) com FinOps 24h, Guardrails N0 e Fallback PT-BR."""
    started = time.perf_counter()
    space = (space_key or "PDTI").strip().upper()

    clean_q_inj = sanitize_prompt_injection(question)
    q_pii = mask_pii(clean_q_inj)
    pii_count = q_pii.redactions_count

    normalized_items = [_normalize_context_item(it) for it in items_context]
    for it in normalized_items:
        it["title"] = sanitize_prompt_injection(it.get("title", ""))
        it["blocked_reason"] = sanitize_prompt_injection(it.get("blocked_reason", ""))

    clean_users: List[Dict[str, Any]] = []
    for u in users_context:
        if not isinstance(u, dict):
            continue
        name_res = mask_pii(str(u.get("name") or ""))
        pii_count += name_res.redactions_count
        clean_users.append(
            {
                "id": str(u.get("id") or "").strip(),
                "name": name_res.sanitized_text,
                "area": str(u.get("area") or "").strip(),
            }
        )
    clean_areas = [str(a).strip() for a in areas_context if a and str(a).strip()]

    # Códigos autorizados: contexto + códigos citados explicitamente na pergunta do usuário
    allowed_codes: set[str] = set(extract_ticket_codes(q_pii.sanitized_text))
    for it in normalized_items:
        if it["code"]:
            allowed_codes.update(extract_ticket_codes(it["code"]))
        if it["parent_code"]:
            allowed_codes.update(extract_ticket_codes(it["parent_code"]))
        allowed_codes.update(extract_ticket_codes(it["title"]))

    det_md, det_actions, det_questions = synthesize_copilot_actions_deterministic(
        space_key=space,
        question=q_pii.sanitized_text,
        normalized_items=normalized_items,
        users_context=clean_users,
        areas_context=clean_areas,
    )

    budget_capped = is_budget_exceeded()
    runtime = resolve_llm_runtime()
    route = select_dual_plane_route(
        "copilot-ask",
        question=q_pii.sanitized_text,
        items_count=len(normalized_items),
        runtime=runtime,
    )
    use_llm = (not budget_capped) and (runtime.enabled or (llm_fn is not None))

    engine_mode: HarnEngineMode = "fallback_n0"
    reported_model = MODEL_N0_BUDGET_CAP if budget_capped else MODEL_N0_FALLBACK
    raw_md = det_md
    actions_out = det_actions
    questions_out = det_questions
    in_tokens = 0
    out_tokens = 0

    if use_llm:
        system_instruction = (
            f"{IMMUTABLE_SYSTEM_PREFIX}"
            "TAREFA: Interprete o pedido do usuário em português e gere JSON estrito com "
            "`answer_markdown`, `proposed_actions` (`action_type` em create_item | move_status | assign_user, "
            "usando `parent_ref`='act_1' para ligar Tasks a um Epic criado no mesmo lote) e `questions` "
            "para eventuais ambiguidades. Nunca invente códigos de cards inexistentes."
        )
        prompt_str = json.dumps(
            {
                "space_key": space,
                "question": q_pii.sanitized_text,
                "items_context": normalized_items[:40],
                "users_context": clean_users[:40],
                "areas_context": clean_areas,
            },
            ensure_ascii=False,
        )
        try:
            caller = llm_fn or _invoke_gemini_structured
            parsed, in_tokens, out_tokens = caller(
                runtime=runtime,
                system_instruction=system_instruction,
                prompt=prompt_str,
                json_schema=_COPILOT_ACTIONS_JSON_SCHEMA,
                model_override=route.model,
                thinking_level=route.thinking_level,
                timeout_seconds=route.timeout_s,
            )
            cand_md = str(parsed.get("answer_markdown") or "").strip()
            raw_acts = parsed.get("proposed_actions")
            raw_qs = parsed.get("questions") or []
            if not cand_md or not isinstance(raw_acts, list):
                raise ValueError("Retorno inválido de copilot-actions pelo LLM.")

            validated_actions: List[ProposedActionItem] = []
            for idx, raw_a in enumerate(raw_acts, start=1):
                if not isinstance(raw_a, dict):
                    continue
                atype = str(raw_a.get("action_type") or "").strip()
                if atype not in _VALID_ACTION_TYPES:
                    continue
                prio = str(raw_a.get("priority") or "medium").strip().lower()
                if prio not in _VALID_PRIORITIES:
                    prio = "medium"
                t_res = mask_pii(str(raw_a.get("title") or "").strip())
                d_res = mask_pii(str(raw_a.get("description") or "").strip())
                r_res = mask_pii(str(raw_a.get("reason") or "").strip())
                pii_count += t_res.redactions_count + d_res.redactions_count + r_res.redactions_count
                item_code = str(raw_a.get("item_code") or "").strip().upper()
                if item_code and allowed_codes and item_code not in allowed_codes:
                    continue
                validated_actions.append(
                    ProposedActionItem(
                        id=str(raw_a.get("id") or f"act_{idx}").strip(),
                        action_type=atype,  # type: ignore[arg-type]
                        space_key=str(raw_a.get("space_key") or space).strip().upper(),
                        title=t_res.sanitized_text or f"Ação {idx}",
                        description=d_res.sanitized_text,
                        item_type=str(raw_a.get("item_type") or "Task").strip() or "Task",
                        priority=prio,
                        status=str(raw_a.get("status") or "BACKLOG").strip().upper(),
                        area=str(raw_a.get("area") or "").strip(),
                        assignee_id=str(raw_a.get("assignee_id") or "").strip(),
                        assignee_name=mask_pii(str(raw_a.get("assignee_name") or "").strip()).sanitized_text,
                        parent_ref=str(raw_a.get("parent_ref") or "").strip(),
                        item_code=item_code,
                        due_date=str(raw_a.get("due_date") or "").strip(),
                        estimated_hours=max(0.0, float(raw_a.get("estimated_hours") or 0.0)),
                        reason=r_res.sanitized_text,
                    )
                )

            cleaned_qs, q_pii_cnt = mask_pii_list([str(q) for q in raw_qs])
            pii_count += q_pii_cnt

            raw_md = cand_md
            actions_out = validated_actions
            questions_out = cleaned_qs
            engine_mode = "vertex"
            reported_model = MODEL_VERTEX_CONTRACT
        except Exception as exc:
            logger.warning("Fallback N0 acionado em copilot-actions: %s", exc)
            raw_md = det_md
            actions_out = det_actions
            questions_out = det_questions
            engine_mode = "fallback_n0"
            reported_model = MODEL_N0_FALLBACK

    post_pii = mask_pii(raw_md)
    pii_count += post_pii.redactions_count
    faith = validate_faithfulness(post_pii.sanitized_text, allowed_codes=allowed_codes)

    if in_tokens == 0:
        in_tokens = estimate_tokens(q_pii.sanitized_text + json.dumps(normalized_items[:20], default=str))
    if out_tokens == 0:
        out_tokens = estimate_tokens(faith.sanitized_text)

    cost_usd = estimate_cost_usd(
        reported_model,
        in_tokens,
        out_tokens,
        is_vertex=(engine_mode == "vertex"),
    )
    record_spend("/v1/copilot-actions", reported_model, in_tokens, out_tokens, cost_usd)
    spend_summary = get_finops_summary()

    # Coleta códigos citados (no markdown e nas ações propostas) apenas dentro de allowed_codes
    cited: List[str] = list(faith.cited_codes)
    for act in actions_out:
        if act.item_code and act.item_code in allowed_codes and act.item_code not in cited:
            cited.append(act.item_code)

    latency_ms = max(1, int((time.perf_counter() - started) * 1000))
    return CopilotActionsOutcome(
        answer_markdown=faith.sanitized_text,
        cited_codes=cited,
        proposed_actions=actions_out,
        questions=questions_out,
        model=reported_model,
        engine_mode=engine_mode,
        latency_ms=latency_ms,
        spend_24h=spend_summary,
        input_tokens=in_tokens,
        output_tokens=out_tokens,
        pii_masked=pii_count > 0,
        pii_redactions_count=pii_count,
        faithfulness_passed=faith.faithfulness_passed,
        hallucinated_codes_blocked=faith.hallucinated_codes_blocked,
    )


def run_plan_card(
    *,
    space_key: str,
    item_code: str,
    title: str,
    description: str,
    item_type: str,
    area: str,
    existing_subtasks: Sequence[str],
    available_areas: Sequence[str],
    llm_fn: Optional[Callable[..., tuple[Dict[str, Any], int, int]]] = None,
) -> PlanCardOutcome:
    """Executa F2 (`POST /v1/plan-card`) com FinOps 24h, Guardrails N0 e Fallback PT-BR."""
    started = time.perf_counter()
    space = (space_key or "PDTI").strip().upper()

    t_res = mask_pii(sanitize_prompt_injection(title))
    d_res = mask_pii(sanitize_prompt_injection(description))
    clean_subs, subs_pii = mask_pii_list(existing_subtasks)
    pii_count = t_res.redactions_count + d_res.redactions_count + subs_pii
    clean_areas = [str(a).strip() for a in available_areas if a and str(a).strip()]

    (
        det_desc,
        det_criteria,
        det_questions,
        det_subtasks,
        det_touches,
    ) = synthesize_plan_card_deterministic(
        space_key=space,
        item_code=item_code,
        title=t_res.sanitized_text,
        description=d_res.sanitized_text,
        item_type=item_type,
        area=area,
        existing_subtasks=clean_subs,
        available_areas=clean_areas,
    )

    budget_capped = is_budget_exceeded()
    runtime = resolve_llm_runtime()
    route = select_dual_plane_route("breakdown-epic", runtime=runtime)
    use_llm = (not budget_capped) and (runtime.enabled or (llm_fn is not None))

    engine_mode: HarnEngineMode = "fallback_n0"
    reported_model = MODEL_N0_BUDGET_CAP if budget_capped else MODEL_N0_FALLBACK
    out_desc = det_desc
    out_criteria = det_criteria
    out_questions = det_questions
    out_subtasks = det_subtasks
    out_touches = det_touches
    in_tokens = 0
    out_tokens = 0

    if use_llm:
        system_instruction = (
            f"{IMMUTABLE_SYSTEM_PREFIX}"
            "TAREFA: Refine a descrição do card em Markdown objetivo, proponha 3 a 5 critérios "
            "de aceite verificáveis (Definition of Done), perguntas de clarificação caso o texto "
            "seja vago, 3 a 4 subtarefas práticas e recursos/arquivos/símbolos tocados."
        )
        prompt_str = json.dumps(
            {
                "space_key": space,
                "item_code": item_code,
                "title": t_res.sanitized_text,
                "description": d_res.sanitized_text,
                "item_type": item_type,
                "area": area,
                "existing_subtasks": clean_subs,
                "available_areas": clean_areas,
            },
            ensure_ascii=False,
        )
        try:
            caller = llm_fn or _invoke_gemini_structured
            parsed, in_tokens, out_tokens = caller(
                runtime=runtime,
                system_instruction=system_instruction,
                prompt=prompt_str,
                json_schema=_PLAN_CARD_JSON_SCHEMA,
                model_override=route.model,
                thinking_level=route.thinking_level,
                timeout_seconds=route.timeout_s,
            )
            cand_desc = mask_pii(str(parsed.get("refined_description") or "").strip())
            pii_count += cand_desc.redactions_count
            cand_criteria, c_pii = mask_pii_list([str(c) for c in (parsed.get("acceptance_criteria") or [])])
            cand_questions, q_pii_c = mask_pii_list([str(q) for q in (parsed.get("clarifying_questions") or [])])
            pii_count += c_pii + q_pii_c

            raw_subs = parsed.get("suggested_subtasks") or []
            parsed_subs: List[SuggestedSubtaskItem] = []
            for s in raw_subs:
                if not isinstance(s, dict):
                    continue
                st = mask_pii(str(s.get("title") or "").strip())
                pii_count += st.redactions_count
                if not st.sanitized_text:
                    continue
                sprio = str(s.get("priority") or "medium").strip().lower()
                if sprio not in _VALID_PRIORITIES:
                    sprio = "medium"
                parsed_subs.append(
                    SuggestedSubtaskItem(
                        title=st.sanitized_text,
                        item_type=str(s.get("item_type") or "Sub-task").strip() or "Sub-task",
                        priority=sprio,
                        estimated_hours=max(0.5, float(s.get("estimated_hours") or 2.0)),
                        area=str(s.get("area") or area or (clean_areas[0] if clean_areas else "Geral")).strip(),
                    )
                )

            raw_touches = [str(t).strip() for t in (parsed.get("suggested_touches") or []) if str(t).strip()]
            if not cand_desc.sanitized_text or not cand_criteria or not parsed_subs:
                raise ValueError("Retorno incompleto de plan-card pelo LLM.")

            out_desc = cand_desc.sanitized_text
            out_criteria = cand_criteria[:6]
            out_questions = cand_questions[:5]
            out_subtasks = parsed_subs[:6]
            out_touches = list(dict.fromkeys([*raw_touches, *det_touches]))[:8]
            engine_mode = "vertex"
            reported_model = MODEL_VERTEX_CONTRACT
        except Exception as exc:
            logger.warning("Fallback N0 acionado em plan-card: %s", exc)
            out_desc = det_desc
            out_criteria = det_criteria
            out_questions = det_questions
            out_subtasks = det_subtasks
            out_touches = det_touches
            engine_mode = "fallback_n0"
            reported_model = MODEL_N0_FALLBACK

    if in_tokens == 0:
        in_tokens = estimate_tokens(f"{t_res.sanitized_text} {d_res.sanitized_text}")
    if out_tokens == 0:
        out_tokens = estimate_tokens(out_desc + " ".join(out_criteria))

    cost_usd = estimate_cost_usd(
        reported_model,
        in_tokens,
        out_tokens,
        is_vertex=(engine_mode == "vertex"),
    )
    record_spend("/v1/plan-card", reported_model, in_tokens, out_tokens, cost_usd)
    spend_summary = get_finops_summary()

    latency_ms = max(1, int((time.perf_counter() - started) * 1000))
    return PlanCardOutcome(
        refined_description=out_desc,
        acceptance_criteria=out_criteria,
        clarifying_questions=out_questions,
        suggested_subtasks=out_subtasks,
        suggested_touches=out_touches,
        model=reported_model,
        engine_mode=engine_mode,
        latency_ms=latency_ms,
        spend_24h=spend_summary,
        input_tokens=in_tokens,
        output_tokens=out_tokens,
        pii_masked=pii_count > 0,
        pii_redactions_count=pii_count,
    )
