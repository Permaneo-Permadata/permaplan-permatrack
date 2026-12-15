#!/usr/bin/env python3
"""Migrador Determinístico N0: Atlassian Jira (`PDTI`, `PLI`, `PTI`) -> `PermaPlan`.

Recursos oficiais (`docs/CONTRACT.md` + `agente_jira/config.py`):
- Modos de operação:
  - `--from-snapshot <arquivo.json>` (offline/CI determinístico)
  - `--live-jira` (REST API v3 `https://grupo-permaneo.atlassian.net` via `JIRA_EMAIL` + `JIRA_API_TOKEN`)
  - `--dry-run` (transforma, valida hierarquia e exibe relatório sem mutação HTTP)
  - `--push` / `--permaplan-url` (envia em ordem topológica `Epic -> Task -> Sub-task` para `POST /api/spaces/{key}/items`)
- Normalização determinística de status duplicados:
  - `Blocked`, `BLOCK`, `Block`, `Block ⛔`, ID `11733`, `Bloqueado` -> `BLOCKED`
  - `Backlog`, `Backlog 📋`, ID `11731` -> `BACKLOG`
  - `Tarefas pendentes`, `To Do`, ID `11728` -> `TODO`
  - `Em andamento`, `In Progress`, ID `11729` -> `IN_PROGRESS`
  - `Em validação`, `In Review`, ID `11732` -> `VALIDATION`
  - `Concluído`, `Done`, ID `11730` -> `DONE`
- Mapeamento completo de 3 níveis (`Epic` -> `Task`/`Story`/`Bug` -> `Sub-task`),
  `Start date` (`customfield_10015`) e `duedate`, conversão ADF -> Markdown e vínculo de `assignee_id`.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import unicodedata
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple

import httpx

JIRA_BASE_URL_DEFAULT = "https://grupo-permaneo.atlassian.net"
PERMAPLAN_URL_DEFAULT = "http://127.0.0.1:8080"
SUPPORTED_PROJECTS = ("PDTI", "PLI", "PTI")

# Custom fields oficiais da Atlassian / Permaneo (`agente_jira/config.py`)
CF_START_DATE = "customfield_10015"
CF_EPIC_LINK_LEGACY = "customfield_10014"
CF_PTI_COMPONENTE = "customfield_19145"
CF_PTI_TIPO_DEMANDA = "customfield_18901"
CF_PTI_ESCOPO = "customfield_12409"
CF_PTI_DIRETORIA_AREA = "customfield_18898"
CF_STORY_POINTS = "customfield_10016"

# Exclusões opcionais de templates de governança no PLI (`agente_jira/config.py`)
PLI_GOVERNANCE_TEMPLATE_KEYS = {"PLI-1144", "PLI-894"}

# Mapeamento por ID numérico de Status do Jira Permaneo (`agente_jira/config.py`)
JIRA_STATUS_ID_MAP: Dict[str, str] = {
    "11733": "BLOCKED",      # Block ⛔
    "11731": "BACKLOG",      # Backlog 📋
    "11728": "TODO",         # Tarefas pendentes 🕓
    "11729": "IN_PROGRESS",  # Em andamento ⏳
    "11732": "VALIDATION",   # Em validação 🔍
    "11730": "DONE",         # Concluído ✅
}

# Mapeamento por ID numérico de IssueType do Jira Permaneo (`agente_jira/config.py`)
JIRA_ISSUETYPE_ID_MAP: Dict[str, Tuple[str, int]] = {
    "11464": ("Epic", 0),
    "11463": ("Task", 1),
    "14699": ("Story", 1),
    "12639": ("Bug", 1),
    "11465": ("Sub-task", 2),
}

# Diretório oficial de usuários seedados (`docs/CONTRACT.md` + `agente_jira/config.py`)
@dataclass(frozen=True)
class PermaneoUserRef:
    user_id: str
    name: str
    email: str
    area: str
    jira_account_ids: Tuple[str, ...] = ()


PERMANEO_USERS: Tuple[PermaneoUserRef, ...] = (
    PermaneoUserRef(
        user_id="usr_vp",
        name="Vinicius Pinheiro",
        email="vinicius.pinheiro@grupopermaneo.com.br",
        area="Dados & IA",
        jira_account_ids=("712020:ebbb08a0-79d7-44fa-89af-a5c0f64ac896",),
    ),
    PermaneoUserRef(
        user_id="usr_gp",
        name="Guilherme Pandur",
        email="guilherme.pandur@grupopermaneo.com.br",
        area="Governança Dados",
        jira_account_ids=("712020:530e68a4-17a4-4e34-a3e4-5b9dfbc5132d",),
    ),
    PermaneoUserRef(
        user_id="usr_cb",
        name="Claudio Brum",
        email="claudio.brum@grupopermaneo.com.br",
        area="Dados & IA",
        jira_account_ids=("712020:85452a39-82a9-4fee-b2dd-cc441c77543a",),
    ),
    PermaneoUserRef(
        user_id="usr_vn",
        name="Vinicius Nascimento",
        email="vinicius.nascimento@grupopermaneo.com.br",
        area="Dados & IA",
        jira_account_ids=("712020:1dcd4a42-888f-4055-a70c-283851606141",),
    ),
    PermaneoUserRef(
        user_id="usr_la",
        name="Lucas Abraão",
        email="lucas.abraao@grupopermaneo.com.br",
        area="Dados & IA",
        jira_account_ids=("712020:35a98456-1a9d-4586-b96b-3f3253717ab0",),
    ),
    PermaneoUserRef(
        user_id="usr_ls",
        name="Lucas Pedroso da Silva",
        email="lucas.silva@grupopermaneo.com.br",
        area="Dados & IA",
        jira_account_ids=(),
    ),
    PermaneoUserRef(
        user_id="usr_ip",
        name="Isabela Portella",
        email="isabela.portella@grupopermaneo.com.br",
        area="Dados & IA",
        jira_account_ids=("712020:dcd37687-3fa6-4d4f-b4de-dfd2abd4cad1",),
    ),
    PermaneoUserRef(
        user_id="usr_yr",
        name="Yuri Nogueira",
        email="yuri.nogueira@grupopermaneo.com.br",
        area="Dados & IA",
        jira_account_ids=(),
    ),
    PermaneoUserRef(
        user_id="usr_vw",
        name="Victoria Vasconcelos",
        email="victoria.vasconcelos@grupopermaneo.com.br",
        area="Comercial",
        jira_account_ids=(),
    ),
    PermaneoUserRef(
        user_id="usr_land",
        name="Larissa Andrade",
        email="larissa.andrade@grupopermaneo.com.br",
        area="Comercial",
        jira_account_ids=(),
    ),
    PermaneoUserRef(
        user_id="usr_lm",
        name="Larissa Moura",
        email="larissa.moura@grupopermaneo.com.br",
        area="Compras",
        jira_account_ids=(),
    ),
    PermaneoUserRef(
        user_id="usr_vm",
        name="Vinicius Mocelin",
        email="vinicius.mocelin@grupopermaneo.com.br",
        area="Compras",
        jira_account_ids=(),
    ),
    PermaneoUserRef(
        user_id="usr_fs",
        name="Felipe Sousa",
        email="felipe.sousa@grupopermaneo.com.br",
        area="GPP",
        jira_account_ids=(),
    ),
    PermaneoUserRef(
        user_id="usr_fb",
        name="Fernando Braga",
        email="fernando.braga@grupopermaneo.com.br",
        area="GPP",
        jira_account_ids=(),
    ),
    PermaneoUserRef(
        user_id="usr_ms",
        name="Myllena Silva",
        email="myllena.silva@grupopermaneo.com.br",
        area="CRM",
        jira_account_ids=(),
    ),
    PermaneoUserRef(
        user_id="usr_cm",
        name="Caroline Macedo",
        email="caroline.macedo@grupopermaneo.com.br",
        area="CRM",
        jira_account_ids=(),
    ),
    PermaneoUserRef(
        user_id="usr_ra",
        name="Raquel Albergaria",
        email="raquel.albergaria@grupopermaneo.com.br",
        area="CRM",
        jira_account_ids=(),
    ),
)


def _strip_accents_and_emojis(value: str) -> str:
    """Remove acentos, emojis e pontuação supérflua para matching determinístico."""
    nfkd = unicodedata.normalize("NFKD", value or "")
    ascii_only = "".join(ch for ch in nfkd if ch.isalnum() or ch in (" ", "_", "-"))
    return re.sub(r"\s+", " ", ascii_only).strip().lower()


def normalize_jira_status(status_obj_or_str: Any) -> str:
    """Normaliza qualquer status do Jira (incluindo duplicados `Blocked` e `BLOCK`) para o schema canônico.

    Saídas válidas (`docs/CONTRACT.md`):
    `BLOCKED` | `BACKLOG` | `TODO` | `IN_PROGRESS` | `VALIDATION` | `DONE`
    """
    status_id = ""
    status_name = ""
    category_key = ""

    if isinstance(status_obj_or_str, dict):
        status_id = str(status_obj_or_str.get("id") or "").strip()
        status_name = str(status_obj_or_str.get("name") or status_obj_or_str.get("label") or "").strip()
        cat = status_obj_or_str.get("statusCategory")
        if isinstance(cat, dict):
            category_key = str(cat.get("key") or "").strip().lower()
    elif status_obj_or_str is not None:
        raw = str(status_obj_or_str).strip()
        if raw.isdigit():
            status_id = raw
        else:
            status_name = raw

    if status_id and status_id in JIRA_STATUS_ID_MAP:
        return JIRA_STATUS_ID_MAP[status_id]

    cleaned = _strip_accents_and_emojis(status_name)

    # 1. Consolidação estrita de status de bloqueio duplicados (`Blocked`, `BLOCK`, `Block ⛔`, `Bloqueado`, etc.)
    if cleaned in ("block", "blocked", "bloqueado", "bloqueada", "impedido", "on hold", "paused", "pausado") or (
        cleaned.startswith("block") or "bloquead" in cleaned or "impedid" in cleaned
    ):
        return "BLOCKED"

    # 2. Backlog
    if cleaned in ("backlog", "novo", "new", "funnel", "triagem") or "backlog" in cleaned:
        return "BACKLOG"

    # 3. Tarefas Pendentes / TODO
    if cleaned in (
        "todo",
        "to do",
        "tarefas pendentes",
        "tarefa pendente",
        "pendente",
        "pendentes",
        "open",
        "aberto",
        "selected for development",
        "pronto para iniciar",
    ):
        return "TODO"

    # 4. Validação / Homologação / Review
    if (
        cleaned
        in (
            "validation",
            "em validacao",
            "validacao",
            "in review",
            "review",
            "code review",
            "homologacao",
            "em homologacao",
            "qa",
            "testing",
            "aguardando validacao",
        )
        or "validac" in cleaned
        or "review" in cleaned
        or "homolog" in cleaned
    ):
        return "VALIDATION"

    # 5. Concluído / Done
    if (
        cleaned
        in (
            "done",
            "concluido",
            "concluida",
            "closed",
            "fechado",
            "resolved",
            "resolvido",
            "finalizado",
            "entregue",
        )
        or "concluid" in cleaned
    ):
        return "DONE"

    # 6. Em andamento / In Progress
    if (
        cleaned
        in (
            "in progress",
            "in_progress",
            "em andamento",
            "andamento",
            "doing",
            "active",
            "em execucao",
            "desenvolvimento",
            "em desenvolvimento",
        )
        or "andamento" in cleaned
        or "progress" in cleaned
    ):
        return "IN_PROGRESS"

    # Fallback por categoria semântica da Atlassian
    if category_key == "done":
        return "DONE"
    if category_key == "indeterminate":
        return "IN_PROGRESS"
    return "TODO"


def normalize_issue_type_and_level(issuetype_obj: Any, has_parent_subtask_flag: bool = False) -> Tuple[str, int]:
    """Mapeia IssueType do Jira para os 3 níveis do PermaPlan:

    - Nível 0: `Epic`
    - Nível 1: `Task` | `Story` | `Bug`
    - Nível 2: `Sub-task`
    """
    type_id = ""
    type_name = ""
    is_subtask = has_parent_subtask_flag

    if isinstance(issuetype_obj, dict):
        type_id = str(issuetype_obj.get("id") or "").strip()
        type_name = str(issuetype_obj.get("name") or "").strip()
        is_subtask = bool(issuetype_obj.get("subtask", False)) or is_subtask
    elif issuetype_obj is not None:
        type_name = str(issuetype_obj).strip()

    if type_id in JIRA_ISSUETYPE_ID_MAP:
        return JIRA_ISSUETYPE_ID_MAP[type_id]

    cleaned = _strip_accents_and_emojis(type_name)
    if is_subtask or cleaned in ("sub-task", "subtask", "subtarefa", "sub-tarefa", "sub tarefa"):
        return ("Sub-task", 2)
    if cleaned in ("epic", "epico"):
        return ("Epic", 0)
    if cleaned in ("story", "historia", "user story"):
        return ("Story", 1)
    if cleaned in ("bug", "erro", "defeito", "incidente"):
        return ("Bug", 1)
    return ("Task", 1)


def normalize_priority(priority_obj: Any) -> str:
    """Normaliza prioridade Jira para `low` | `medium` | `high` | `critical`."""
    name = ""
    if isinstance(priority_obj, dict):
        name = str(priority_obj.get("name") or "")
    elif priority_obj is not None:
        name = str(priority_obj)
    cleaned = _strip_accents_and_emojis(name)
    if cleaned in ("highest", "critical", "critica", "critico", "blocker", "urgente"):
        return "critical"
    if cleaned in ("high", "alta", "major", "importante"):
        return "high"
    if cleaned in ("low", "lowest", "baixa", "minor", "trivial"):
        return "low"
    return "medium"


def normalize_iso_date(raw_date: Any) -> str:
    """Normaliza `YYYY-MM-DD` ou timestamp ISO para `YYYY-MM-DD` (ou string vazia se nulo)."""
    if not raw_date:
        return ""
    text = str(raw_date).strip()
    match = re.match(r"^(\d{4}-\d{2}-\d{2})", text)
    return match.group(1) if match else ""


def extract_adf_text(node: Any) -> str:
    """Converte Atlassian Document Format (ADF JSON v1) ou string em texto/Markdown limpo."""
    if node is None:
        return ""
    if isinstance(node, str):
        return node.strip()
    if isinstance(node, list):
        return "\n".join(part for part in (extract_adf_text(child) for child in node) if part).strip()
    if not isinstance(node, dict):
        return str(node).strip()

    node_type = node.get("type", "")
    if node_type == "text":
        return str(node.get("text") or "")
    if node_type == "hardBreak":
        return "\n"

    children = node.get("content") or []
    rendered_children = [extract_adf_text(ch) for ch in children]

    if node_type == "heading":
        level = int((node.get("attrs") or {}).get("level", 2))
        prefix = "#" * max(1, min(level, 6))
        return f"{prefix} {''.join(rendered_children).strip()}"
    if node_type == "listItem":
        return f"- {' '.join(p.strip() for p in rendered_children if p.strip())}"
    if node_type in ("paragraph", "blockquote"):
        joined = "".join(rendered_children).strip()
        return f"> {joined}" if (node_type == "blockquote" and joined) else joined
    if node_type in ("bulletList", "orderedList", "doc"):
        return "\n".join(p for p in rendered_children if p.strip()).strip()

    return " ".join(p for p in rendered_children if p).strip()


def resolve_permaneo_assignee(assignee_obj: Any, space_key: str) -> Tuple[str, str, str]:
    """Resolve `assignee` do Jira para `(assignee_id, assignee_name, area)` do PermaPlan."""
    default_area_by_space = {
        "PDTI": "Dados & IA",
        "PLI": "Dados & IA",
        "PTI": "Sistemas",
    }
    fallback_area = default_area_by_space.get(space_key.upper(), "Dados & IA")

    if not assignee_obj:
        return ("", "", fallback_area)

    account_id = ""
    email = ""
    display_name = ""

    if isinstance(assignee_obj, dict):
        account_id = str(assignee_obj.get("accountId") or "").strip()
        email = str(assignee_obj.get("emailAddress") or "").strip().lower()
        display_name = str(assignee_obj.get("displayName") or assignee_obj.get("name") or "").strip()
    else:
        display_name = str(assignee_obj).strip()

    for usr in PERMANEO_USERS:
        if account_id and account_id in usr.jira_account_ids:
            return (usr.user_id, usr.name, usr.area)
        if email and email == usr.email.lower():
            return (usr.user_id, usr.name, usr.area)

    norm_display = _strip_accents_and_emojis(display_name)
    if norm_display:
        for usr in PERMANEO_USERS:
            norm_usr = _strip_accents_and_emojis(usr.name)
            if norm_usr == norm_display or norm_usr in norm_display or norm_display in norm_usr:
                return (usr.user_id, usr.name, usr.area)
        if "isabela" in norm_display and "portella" in norm_display:
            return ("usr_ip", "Isabela Portella", "Sistemas")

    return ("", display_name, fallback_area)


def _extract_custom_scalar(val: Any) -> Any:
    """Extrai valor escalar legível de campos customizados do Jira (select option, array, número ou texto)."""
    if val is None:
        return None
    if isinstance(val, (int, float, bool)):
        return val
    if isinstance(val, str):
        stripped = val.strip()
        return stripped if stripped else None
    if isinstance(val, dict):
        return val.get("value") or val.get("name") or val.get("key")
    if isinstance(val, list):
        extracted = [_extract_custom_scalar(v) for v in val]
        non_empty = [str(x) for x in extracted if x is not None and str(x).strip()]
        return ", ".join(non_empty) if non_empty else None
    return str(val)


@dataclass
class MigratedWorkItem:
    """Representação determinística pronta para `POST /api/spaces/{key}/items` no PermaPlan."""

    space_key: str
    jira_key: str
    parent_jira_key: str
    level: int
    item_type: str
    title: str
    description: str
    area: str
    assignee_id: str
    assignee_name: str
    status: str
    priority: str
    start_date: str
    due_date: str
    estimated_hours: float
    direct_hours: float
    blocked_reason: str
    custom_values: Dict[str, Any] = field(default_factory=dict)
    comments_preview: List[str] = field(default_factory=list)
    created_at: str = ""
    updated_at: str = ""

    def to_permaplan_payload(self, resolved_parent_id: Optional[str] = None) -> Dict[str, Any]:
        """Gera o JSON compatível com `POST /api/spaces/{spaceKey}/items` (`docs/CONTRACT.md`)."""
        payload: Dict[str, Any] = {
            "code": self.jira_key,
            "parent_id": resolved_parent_id,
            "parent_code": self.parent_jira_key,
            "level": self.level,
            "item_type": self.item_type,
            "title": self.title,
            "description": self.description,
            "area": self.area,
            "assignee_id": self.assignee_id or None,
            "status": self.status,
            "priority": self.priority,
            "start_date": self.start_date,
            "due_date": self.due_date,
            "estimated_hours": self.estimated_hours,
            "direct_hours": self.direct_hours,
            "blocked_reason": self.blocked_reason,
            "note": self.blocked_reason
            if self.status == "BLOCKED"
            else f"Migrado deterministicamente do Jira ({self.jira_key})",
            "custom_values": self.custom_values,
        }
        return payload


def transform_single_jira_issue(raw_issue: Dict[str, Any]) -> MigratedWorkItem:
    """Transforma um objeto issue REST v3 do Jira em `MigratedWorkItem`."""
    jira_key = str(raw_issue.get("key") or "").strip().upper()
    fields = raw_issue.get("fields") or {}

    project_obj = fields.get("project") or {}
    space_key = str(
        project_obj.get("key")
        or (jira_key.split("-", 1)[0] if "-" in jira_key else "PDTI")
    ).strip().upper()

    item_type, level = normalize_issue_type_and_level(fields.get("issuetype"))
    status = normalize_jira_status(fields.get("status"))
    priority = normalize_priority(fields.get("priority"))

    parent_obj = fields.get("parent") or {}
    parent_jira_key = str(parent_obj.get("key") or fields.get(CF_EPIC_LINK_LEGACY) or "").strip().upper()
    # Épicos são sempre raiz (nível 0)
    if level == 0:
        parent_jira_key = ""

    title = str(fields.get("summary") or f"Item migrado {jira_key}").strip()
    description = extract_adf_text(fields.get("description"))

    assignee_id, assignee_name, area = resolve_permaneo_assignee(fields.get("assignee"), space_key=space_key)
    custom_area = _extract_custom_scalar(fields.get(CF_PTI_DIRETORIA_AREA))
    if custom_area:
        area = str(custom_area)

    # Mapeamento determinístico de datas: Start date (`customfield_10015`) e `duedate`
    start_date = normalize_iso_date(fields.get(CF_START_DATE) or fields.get("startDate"))
    due_date = normalize_iso_date(fields.get("duedate") or fields.get("dueDate"))

    est_secs = fields.get("timeoriginalestimate") or 0
    spent_secs = fields.get("timespent") or 0
    estimated_hours = round(float(est_secs) / 3600.0, 2) if est_secs else 0.0
    direct_hours = round(float(spent_secs) / 3600.0, 2) if spent_secs else 0.0

    # Extração de comentários recentes
    comment_block = fields.get("comment") or {}
    raw_comments = comment_block.get("comments") if isinstance(comment_block, dict) else []
    comments_preview: List[str] = []
    for c in (raw_comments or [])[-5:]:
        if isinstance(c, dict):
            txt = extract_adf_text(c.get("body"))
            if txt:
                comments_preview.append(txt)
        elif isinstance(c, str) and c.strip():
            comments_preview.append(c.strip())

    # Regra Crítica CONTRACT.md: status `BLOCKED` exige `requires_note == true` (`blocked_reason` não vazio)
    explicit_block_reason = str(
        fields.get("blocked_reason")
        or fields.get("flagged_reason")
        or ""
    ).strip()
    if status == "BLOCKED":
        if explicit_block_reason:
            blocked_reason = explicit_block_reason
        elif comments_preview:
            blocked_reason = comments_preview[-1][:240]
        else:
            blocked_reason = f"Impedimento herdado na migração determinística do Jira ({jira_key})."
    else:
        blocked_reason = explicit_block_reason

    custom_values: Dict[str, Any] = {"jira_key": jira_key}
    for cf_id, target_key in (
        (CF_PTI_COMPONENTE, "componente"),
        (CF_PTI_TIPO_DEMANDA, "tipo_demanda"),
        (CF_PTI_ESCOPO, "escopo"),
        (CF_STORY_POINTS, "story_points"),
    ):
        val = _extract_custom_scalar(fields.get(cf_id))
        if val is not None:
            custom_values[target_key] = val

    return MigratedWorkItem(
        space_key=space_key,
        jira_key=jira_key,
        parent_jira_key=parent_jira_key,
        level=level,
        item_type=item_type,
        title=title,
        description=description,
        area=area,
        assignee_id=assignee_id,
        assignee_name=assignee_name,
        status=status,
        priority=priority,
        start_date=start_date,
        due_date=due_date,
        estimated_hours=estimated_hours,
        direct_hours=direct_hours,
        blocked_reason=blocked_reason,
        custom_values=custom_values,
        comments_preview=comments_preview,
        created_at=str(fields.get("created") or ""),
        updated_at=str(fields.get("updated") or ""),
    )


def transform_jira_issues(
    raw_issues: Iterable[Dict[str, Any]],
    *,
    skip_pli_templates: bool = False,
) -> List[MigratedWorkItem]:
    """Converte e ordena topologicamente (`Epic -> Task -> Sub-task`) uma coleção de issues do Jira."""
    items: List[MigratedWorkItem] = []
    by_key: Dict[str, MigratedWorkItem] = {}

    for raw in raw_issues:
        key = str(raw.get("key") or "").strip().upper()
        if skip_pli_templates and key in PLI_GOVERNANCE_TEMPLATE_KEYS:
            continue
        migrated = transform_single_jira_issue(raw)
        items.append(migrated)
        if migrated.jira_key:
            by_key[migrated.jira_key] = migrated

    # Garantia de consistência de hierarquia Epic (0) -> Task/Story/Bug (1) -> Sub-task (2)
    for item in items:
        if item.parent_jira_key and item.parent_jira_key in by_key:
            parent = by_key[item.parent_jira_key]
            if parent.level == 0 and item.level == 0:
                item.level = 1
                if item.item_type == "Epic":
                    item.item_type = "Task"
            elif parent.level >= 1 and item.level < 2:
                item.level = 2
                item.item_type = "Sub-task"

    # Ordenação determinística: primeiro nível hierárquico (0 -> 1 -> 2), depois espaço e chave
    items.sort(key=lambda x: (x.level, x.space_key, x.jira_key))
    return items


def load_issues_from_snapshot(snapshot_path: Path) -> List[Dict[str, Any]]:
    """Carrega snapshot JSON local (aceita lista direta `[...]` ou envelope `{"issues": [...]}`)."""
    raw_data = json.loads(snapshot_path.read_text(encoding="utf-8"))
    if isinstance(raw_data, list):
        return raw_data
    if isinstance(raw_data, dict) and isinstance(raw_data.get("issues"), list):
        return raw_data["issues"]
    raise ValueError(f"Formato inválido de snapshot Jira em {snapshot_path}")


def fetch_live_jira_issues(
    *,
    projects: Sequence[str] = SUPPORTED_PROJECTS,
    base_url: str = JIRA_BASE_URL_DEFAULT,
    email: Optional[str] = None,
    api_token: Optional[str] = None,
    max_per_page: int = 100,
    since_days: Optional[int] = None,
    http_client: Optional[httpx.Client] = None,
) -> List[Dict[str, Any]]:
    """Consulta paginada na API REST v3 (`/rest/api/3/search/jql`) para `PDTI`, `PLI` e `PTI`."""
    resolved_email = (email or os.environ.get("JIRA_EMAIL") or "").strip()
    resolved_token = (api_token or os.environ.get("JIRA_API_TOKEN") or "").strip()
    if not resolved_email or not resolved_token:
        raise RuntimeError(
            "Modo --live-jira requer variáveis de ambiente JIRA_EMAIL e JIRA_API_TOKEN configuradas."
        )

    clean_projects = [p.strip().upper() for p in projects if p and p.strip()]
    quoted_projects = ", ".join(f'"{p}"' for p in clean_projects)
    if since_days is not None and since_days > 0:
        jql = f"project in ({quoted_projects}) AND updated >= -{since_days}d ORDER BY updated DESC"
    else:
        jql = f"project in ({quoted_projects}) ORDER BY created ASC"

    fields = [
        "key",
        "project",
        "summary",
        "description",
        "status",
        "priority",
        "assignee",
        "parent",
        "issuetype",
        "duedate",
        CF_START_DATE,
        CF_EPIC_LINK_LEGACY,
        CF_PTI_COMPONENTE,
        CF_PTI_TIPO_DEMANDA,
        CF_PTI_ESCOPO,
        CF_PTI_DIRETORIA_AREA,
        CF_STORY_POINTS,
        "comment",
        "timespent",
        "timeoriginalestimate",
        "created",
        "updated",
    ]

    url = f"{base_url.rstrip('/')}/rest/api/3/search/jql"
    auth = httpx.BasicAuth(resolved_email, resolved_token)
    headers = {"Accept": "application/json"}

    all_issues: List[Dict[str, Any]] = []
    next_page_token: Optional[str] = None

    owns_client = http_client is None
    client = http_client or httpx.Client(timeout=30.0)
    try:
        while True:
            params: Dict[str, Any] = {
                "jql": jql,
                "fields": ",".join(fields),
                "maxResults": min(max_per_page, 100),
            }
            if next_page_token:
                params["nextPageToken"] = next_page_token

            resp = client.get(url, params=params, auth=auth, headers=headers)
            if resp.status_code != 200:
                raise RuntimeError(f"Erro Jira API ({resp.status_code}): {resp.text}")

            body = resp.json()
            batch = body.get("issues") or []
            if not batch:
                break
            all_issues.extend(batch)

            next_page_token = body.get("nextPageToken")
            if body.get("isLast", False) or not next_page_token:
                break
    finally:
        if owns_client:
            client.close()

    return all_issues


def push_items_to_permaplan(
    items: Sequence[MigratedWorkItem],
    *,
    permaplan_url: str = PERMAPLAN_URL_DEFAULT,
    user_id_header: str = "usr_vp",
    bearer_token: Optional[str] = None,
    http_client: Optional[httpx.Client] = None,
) -> Dict[str, Any]:
    """Envia os itens ordenados (`Epic -> Task -> Sub-task`) via `POST /api/spaces/{key}/items`."""
    headers: Dict[str, str] = {
        "Content-Type": "application/json",
        "Accept": "application/json",
        "X-User-Id": user_id_header,
    }
    token = bearer_token or os.environ.get("PERMAPLAN_TOKEN")
    if token:
        headers["Authorization"] = f"Bearer {token}"

    # Mapeia jira_key -> id interno criado no PermaPlan para vincular filhos (`parent_id`)
    created_id_by_jira_key: Dict[str, str] = {}
    created_count = 0
    errors: List[Dict[str, Any]] = []

    owns_client = http_client is None
    client = http_client or httpx.Client(timeout=20.0)
    try:
        for item in sorted(items, key=lambda x: (x.level, x.space_key, x.jira_key)):
            parent_id = created_id_by_jira_key.get(item.parent_jira_key) if item.parent_jira_key else None
            payload = item.to_permaplan_payload(resolved_parent_id=parent_id)
            endpoint = f"{permaplan_url.rstrip('/')}/api/spaces/{item.space_key}/items"

            resp = client.post(endpoint, json=payload, headers=headers)
            if resp.status_code in (200, 201):
                data = resp.json() if resp.content else {}
                item_obj = data.get("item") if isinstance(data.get("item"), dict) else data
                new_id = str((item_obj or {}).get("id") or item.jira_key)
                created_id_by_jira_key[item.jira_key] = new_id
                created_count += 1
            else:
                errors.append(
                    {
                        "jira_key": item.jira_key,
                        "status_code": resp.status_code,
                        "detail": resp.text[:300],
                    }
                )
    finally:
        if owns_client:
            client.close()

    return {
        "pushed_count": created_count,
        "failed_count": len(errors),
        "id_mapping": created_id_by_jira_key,
        "errors": errors,
    }


def build_migration_report(items: Sequence[MigratedWorkItem]) -> Dict[str, Any]:
    """Gera estatísticas determinísticas de auditoria da migração."""
    by_space: Dict[str, int] = {}
    by_status: Dict[str, int] = {}
    by_level: Dict[str, int] = {"Epic (L0)": 0, "Task/Story/Bug (L1)": 0, "Sub-task (L2)": 0}

    for it in items:
        by_space[it.space_key] = by_space.get(it.space_key, 0) + 1
        by_status[it.status] = by_status.get(it.status, 0) + 1
        if it.level == 0:
            by_level["Epic (L0)"] += 1
        elif it.level == 1:
            by_level["Task/Story/Bug (L1)"] += 1
        else:
            by_level["Sub-task (L2)"] += 1

    return {
        "total_migrated": len(items),
        "by_space": by_space,
        "by_status": by_status,
        "by_hierarchy_level": by_level,
    }


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(
        description="Migrador Determinístico N0: Jira (PDTI, PLI, PTI) -> PermaPlan"
    )
    source_group = parser.add_mutually_exclusive_group(required=False)
    source_group.add_argument(
        "--from-snapshot",
        type=str,
        default=None,
        help="Caminho para arquivo JSON de snapshot do Jira REST v3.",
    )
    source_group.add_argument(
        "--live-jira",
        action="store_true",
        help="Extrai issues ao vivo de https://grupo-permaneo.atlassian.net usando JIRA_EMAIL e JIRA_API_TOKEN.",
    )
    parser.add_argument(
        "--projects",
        type=str,
        default="PDTI,PLI,PTI",
        help="Lista de projetos separados por vírgula para --live-jira (padrão: PDTI,PLI,PTI).",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Executa transformação e validação sem enviar POST para a API do PermaPlan.",
    )
    parser.add_argument(
        "--push",
        action="store_true",
        help="Envia os itens transformados via POST /api/spaces/{key}/items ao PermaPlan.",
    )
    parser.add_argument(
        "--permaplan-url",
        type=str,
        default=os.environ.get("PERMAPLAN_URL", PERMAPLAN_URL_DEFAULT),
        help="URL base da API Go do PermaPlan (padrão: http://127.0.0.1:8080).",
    )
    parser.add_argument(
        "--skip-pli-templates",
        action="store_true",
        help="Ignora épicos de template/governança do PLI (PLI-1144 e PLI-894).",
    )
    parser.add_argument(
        "--since-days",
        type=int,
        default=None,
        help="Filtro incremental JQL para --live-jira (`updated >= -Nd`).",
    )
    parser.add_argument(
        "--output-json",
        type=str,
        default=None,
        help="Caminho opcional para salvar os payloads normalizados em JSON.",
    )

    args = parser.parse_args(argv)

    default_sample = Path(__file__).resolve().parent / "fixtures" / "jira_snapshot_sample.json"
    if args.live_jira:
        projects = [p.strip() for p in args.projects.split(",") if p.strip()]
        raw_issues = fetch_live_jira_issues(projects=projects, since_days=args.since_days)
        source_label = f"live-jira ({','.join(projects)})" + (
            f" since -{args.since_days}d" if args.since_days else ""
        )
    else:
        snapshot_file = Path(args.from_snapshot) if args.from_snapshot else default_sample
        if not snapshot_file.exists():
            print(f"[ERRO] Snapshot não encontrado: {snapshot_file}", file=sys.stderr)
            return 2
        raw_issues = load_issues_from_snapshot(snapshot_file)
        source_label = f"snapshot:{snapshot_file}"

    migrated = transform_jira_issues(raw_issues, skip_pli_templates=args.skip_pli_templates)
    report = build_migration_report(migrated)

    output_envelope: Dict[str, Any] = {
        "ok": True,
        "mode": "dry-run" if (args.dry_run or not args.push) else "push",
        "source": source_label,
        "summary": report,
        "items": [asdict(it) for it in migrated],
    }

    if args.push and not args.dry_run:
        push_result = push_items_to_permaplan(
            migrated,
            permaplan_url=args.permaplan_url,
        )
        output_envelope["push_result"] = push_result
        if push_result["failed_count"] > 0:
            output_envelope["ok"] = False

    if args.output_json:
        out_path = Path(args.output_json)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(json.dumps(output_envelope, ensure_ascii=False, indent=2), encoding="utf-8")

    print(json.dumps(output_envelope["summary"], ensure_ascii=False, indent=2))
    return 0 if output_envelope["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
