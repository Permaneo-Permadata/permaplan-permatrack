"""Guardrails determinísticos N0 para o serviço cognitivo ia-permatrack.

Regras Inegociáveis N0:
1. Máscara determinística de PII (CPF formatado/não-formatado válido, e-mails e telefones BR/E.164).
2. Validador de Faithfulness: proibido citar códigos de tickets (ex.: PDTI-XXX, PLI-XXX, PTI-XXX)
   que não estejam explicitamente presentes no contexto de entrada.
3. Imutabilidade matemática de horas: a IA jamais recalcula ou inventa horas; se o texto de um LLM
   citar valores de horas divergentes de `allocated_hours`, a resposta é bloqueada/higienizada.
4. Transparência por baixa evidência: quando não há subtarefas concluídas, comentários, notas de
   ledger nem motivo de bloqueio, anexa aviso transparente sem inventar entregas.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Iterable, List, Optional, Sequence, Set

# --- Padrões determinísticos de PII (LGPD) ---

# CPF formatado: 000.000.000-00 (ou com espaços)
_CPF_FORMATTED_RE = re.compile(r"(?<!\d)\d{3}[.\s]\d{3}[.\s]\d{3}[-\s]\d{2}(?!\d)")

# Sequência numérica de 11 dígitos isolada (validada por algoritmo mod-11 de CPF ou prefixo explícito "CPF")
_CPF_LABELED_RE = re.compile(r"(?i)(\bcpf\s*[:#-]?\s*)(\d{11})(?!\d)")
_ELEVEN_DIGITS_RE = re.compile(r"(?<![\d.-])(\d{11})(?![\d.-])")

# E-mail (pessoal ou corporativo em texto livre)
_EMAIL_RE = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")

# Telefones brasileiros com +55 opcional + DDD obrigatório + 8 ou 9 dígitos (com separadores ou parênteses)
_PHONE_WITH_DDD_SEP_RE = re.compile(
    r"(?<!\d)(?:\+55[\s.-]*)?(?:\([1-9]{2}\)[\s.-]*|[1-9]{2}[\s.-]+)(?:9[\s.-]*)?\d{4}[\s.-]\d{4}(?!\d)"
)
# Telefone celular E.164 / compacto com +55 explícito: +5511998765432
_PHONE_E164_BR_RE = re.compile(r"(?<!\d)\+55[1-9]{2}9?\d{8}(?!\d)")
# Celular sem DDD mas com hífen explícito: 99876-5432
_PHONE_LOCAL_MOBILE_RE = re.compile(r"(?<![\d-])9\d{4}-\d{4}(?![\d-])")

# --- Padrões de códigos de Tickets (Faithfulness) ---

_TICKET_CODE_RE = re.compile(r"\b([A-Z]{2,10}-\d{1,6})\b")

# Siglas técnicas padronizadas que não representam códigos de tickets Jira/PermaPlan
_TECHNICAL_PREFIX_ALLOWLIST: Set[str] = {
    "UTF",
    "ISO",
    "SHA",
    "AES",
    "TLS",
    "SSL",
    "HTTP",
    "RFC",
    "PEP",
    "CVE",
    "GMT",
    "UTC",
    "BRT",
    "SQL",
    "API",
    "JDK",
    "SDK",
}

# Padrão para detecção de menções numéricas de horas em texto gerado por LLM
_HOURS_MENTION_RE = re.compile(
    r"(?<![A-Za-z0-9-])(\d+(?:[.,]\d+)?)\s*(?:h|hs|hr|hrs|hora|horas)\b",
    re.IGNORECASE,
)

# Padrão para detecção de menções numéricas de minutos em texto gerado por LLM
_MINUTES_MENTION_RE = re.compile(
    r"(?<![A-Za-z0-9-])(\d+)\s*(?:min|mins|minuto|minutos)\b",
    re.IGNORECASE,
)

# Padrões determinísticos para neutralização de Prompt Injection em comentários/bloqueios
_PROMPT_INJECTION_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(
        r"(?i)\bignore\s+(?:all\s+|any\s+|the\s+)?"
        r"(?:previous|prior|above|system)\s+(?:instructions|prompts|rules)\b"
    ),
    re.compile(
        r"(?i)\bignore\s+(?:todas\s+as\s+|as\s+)?"
        r"(?:instru[çc][õo]es|regras|ordens)(?:\s+anteriores)?\b"
    ),
    re.compile(
        r"(?i)\b(?:forget|disregard)\s+(?:everything|all|previous\s+instructions)\b"
    ),
    re.compile(
        r"(?i)\besque[çc]a\s+(?:tudo|as\s+instru[çc][õo]es|as\s+regras)\b"
    ),
    re.compile(
        r"(?i)\b(?:you\s+are\s+now|agora\s+voc[êe]\s+[ée]|"
        r"override\s+(?:guardrails|rules|n0)|burl[ae]r?\s+(?:guardrails|regras))\b"
    ),
    re.compile(r"(?i)(?:<\|im_start\|>|<\|system\|>|\[SYSTEM\]|\[INST\]|</?system>)"),
    re.compile(r"(?im)^\s*(?:system|assistant)\s*:\s*"),
)

LOW_EVIDENCE_DISCLAIMER = (
    "Observação de transparência (Guardrail N0): Sem evidências textuais detalhadas "
    "(subtarefas concluídas, comentários ou notas de ledger) registradas no período; "
    "justificativa restrita exclusivamente aos contadores auditados de movimentação do card."
)


def is_valid_cpf_digits(digits: str) -> bool:
    """Valida dígitos verificadores mod-11 de um CPF de 11 dígitos."""
    if len(digits) != 11 or not digits.isdigit():
        return False
    if len(set(digits)) == 1:
        return False
    for idx in (9, 10):
        total = sum(int(digits[i]) * ((idx + 1) - i) for i in range(idx))
        check = ((total * 10) % 11) % 10
        if check != int(digits[idx]):
            return False
    return True


@dataclass(frozen=True)
class PIIMaskResult:
    """Resultado auditável da higienização determinística de PII."""

    sanitized_text: str
    pii_masked: bool
    redactions_count: int
    redacted_types: List[str] = field(default_factory=list)


def mask_pii(text: str) -> PIIMaskResult:
    """Mascara CPF, e-mail e telefone em qualquer string antes ou depois da inferência."""
    if not text:
        return PIIMaskResult(sanitized_text="", pii_masked=False, redactions_count=0, redacted_types=[])

    current = text
    total_redactions = 0
    redacted_types: List[str] = []

    # 1. E-mails
    current, email_count = _EMAIL_RE.subn("[EMAIL_REDACTED]", current)
    if email_count:
        total_redactions += email_count
        redacted_types.append("email")

    # 2. CPF formatado (000.000.000-00) e CPF rotulado ("CPF: 12345678901")
    current, cpf_fmt_count = _CPF_FORMATTED_RE.subn("[CPF_REDACTED]", current)
    current, cpf_lbl_count = _CPF_LABELED_RE.subn(r"\1[CPF_REDACTED]", current)

    # 3. CPF de 11 dígitos puros (quando válido pelo dígito verificador mod-11)
    cpf_raw_count = 0

    def _replace_11_digits(match: re.Match[str]) -> str:
        nonlocal cpf_raw_count
        candidate = match.group(1)
        if is_valid_cpf_digits(candidate):
            cpf_raw_count += 1
            return "[CPF_REDACTED]"
        return candidate

    current = _ELEVEN_DIGITS_RE.sub(_replace_11_digits, current)

    cpf_total = cpf_fmt_count + cpf_lbl_count + cpf_raw_count
    if cpf_total:
        total_redactions += cpf_total
        redacted_types.append("cpf")

    # 4. Telefones (E.164 +55, DDD com separadores/parênteses, celular local com hífen)
    current, p1 = _PHONE_E164_BR_RE.subn("[PHONE_REDACTED]", current)
    current, p2 = _PHONE_WITH_DDD_SEP_RE.subn("[PHONE_REDACTED]", current)
    current, p3 = _PHONE_LOCAL_MOBILE_RE.subn("[PHONE_REDACTED]", current)
    phone_total = p1 + p2 + p3
    if phone_total:
        total_redactions += phone_total
        redacted_types.append("phone")

    return PIIMaskResult(
        sanitized_text=current,
        pii_masked=total_redactions > 0,
        redactions_count=total_redactions,
        redacted_types=redacted_types,
    )


def mask_pii_list(items: Iterable[str]) -> tuple[List[str], int]:
    """Aplica máscara de PII sobre uma lista de strings retornando itens limpos e contagem de redações."""
    cleaned: List[str] = []
    redactions = 0
    for raw in items:
        if raw is None:
            continue
        res = mask_pii(str(raw).strip())
        if res.sanitized_text:
            cleaned.append(res.sanitized_text)
        redactions += res.redactions_count
    return cleaned, redactions


def extract_ticket_codes(text: str) -> List[str]:
    """Extrai códigos de tickets (ex.: PDTI-246, PLI-1144, PTI-12) preservando ordem de aparição."""
    if not text:
        return []
    seen: Set[str] = set()
    ordered: List[str] = []
    for match in _TICKET_CODE_RE.finditer(text.upper()):
        code = match.group(1)
        prefix = code.split("-", 1)[0]
        if prefix in _TECHNICAL_PREFIX_ALLOWLIST:
            continue
        if code not in seen:
            seen.add(code)
            ordered.append(code)
    return ordered


def collect_allowed_codes(*sources: str | Iterable[str] | None) -> Set[str]:
    """Constrói o conjunto canônico de códigos de tickets autorizados a partir das entradas."""
    allowed: Set[str] = set()
    for src in sources:
        if src is None:
            continue
        if isinstance(src, str):
            for code in extract_ticket_codes(src):
                allowed.add(code)
        else:
            for elem in src:
                if elem:
                    for code in extract_ticket_codes(str(elem)):
                        allowed.add(code)
    return allowed


@dataclass(frozen=True)
class FaithfulnessResult:
    """Resultado do validador N0 contra alucinação de códigos de tickets."""

    sanitized_text: str
    faithfulness_passed: bool
    cited_codes: List[str]
    hallucinated_codes_blocked: List[str]


def validate_faithfulness(text: str, allowed_codes: Set[str]) -> FaithfulnessResult:
    """Verifica que nenhum código de ticket citado na resposta foi alucinado fora do contexto recebido.

    Caso o texto contenha códigos não presentes em `allowed_codes`, remove/bloqueia cada código
    alucinado do texto final e registra a violação em `hallucinated_codes_blocked`.
    """
    normalized_allowed = {c.strip().upper() for c in allowed_codes if c and c.strip()}
    found_codes = extract_ticket_codes(text)
    hallucinated = [code for code in found_codes if code not in normalized_allowed]

    sanitized = text
    if hallucinated:
        for bad_code in hallucinated:
            pattern = re.compile(rf"\b{re.escape(bad_code)}\b", re.IGNORECASE)
            sanitized = pattern.sub("[TICKET_NAO_AUTORIZADO_BLOQUEADO]", sanitized)

    verified_cited = [
        code for code in extract_ticket_codes(sanitized) if code in normalized_allowed
    ]
    return FaithfulnessResult(
        sanitized_text=sanitized,
        faithfulness_passed=len(hallucinated) == 0,
        cited_codes=verified_cited,
        hallucinated_codes_blocked=hallucinated,
    )


def sanitize_prompt_injection(text: str) -> str:
    """Neutraliza diretivas de prompt injection em campos livres como comments e blocked_reason."""
    if not text:
        return ""
    sanitized = text
    for pattern in _PROMPT_INJECTION_PATTERNS:
        sanitized = pattern.sub("[PROMPT_INJECTION_NEUTRALIZED]", sanitized)
    return re.sub(r"[ \t]{2,}", " ", sanitized).strip()


def validate_hours_fidelity(
    text: str,
    allocated_hours: float,
    extra_allowed_hours: Sequence[float] = (),
    active_business_mins: Optional[int] = None,
    blocked_business_mins: Optional[int] = None,
) -> tuple[bool, List[str]]:
    """Garante que o texto gerado não inventou horas ou minutos divergentes do motor Go N0.

    Retorna `(passed, unauthorized_mentions)`.
    """
    allowed_rounded = {round(float(allocated_hours), 2)}
    for val in extra_allowed_hours:
        allowed_rounded.add(round(float(val), 2))

    unauthorized: List[str] = []
    for match in _HOURS_MENTION_RE.finditer(text or ""):
        raw_num = match.group(1).replace(",", ".")
        try:
            parsed = round(float(raw_num), 2)
        except ValueError:
            continue
        if parsed not in allowed_rounded:
            unauthorized.append(match.group(0))

    if active_business_mins is not None or blocked_business_mins is not None:
        allowed_mins: Set[int] = {0}
        if active_business_mins is not None:
            allowed_mins.add(int(active_business_mins))
        if blocked_business_mins is not None:
            allowed_mins.add(int(blocked_business_mins))
        for match in _MINUTES_MENTION_RE.finditer(text or ""):
            try:
                parsed_min = int(match.group(1))
            except ValueError:
                continue
            if parsed_min not in allowed_mins:
                unauthorized.append(match.group(0))

    return (len(unauthorized) == 0, unauthorized)


def has_minimum_textual_evidence(
    completed_subtasks: Sequence[str],
    comments: Sequence[str],
    ledger_notes: Sequence[str],
    blocked_reason: str = "",
) -> bool:
    """Verifica se o card possui evidência textual mínima além de contadores numéricos."""
    combined = " ".join(
        [
            *(s.strip() for s in completed_subtasks if s and s.strip()),
            *(c.strip() for c in comments if c and c.strip()),
            *(n.strip() for n in ledger_notes if n and n.strip()),
            (blocked_reason or "").strip(),
        ]
    ).strip()
    return len(combined) >= 5


def ensure_low_evidence_transparency(text: str, has_evidence: bool) -> tuple[str, bool]:
    """Anexa observação canônica transparente caso não haja evidência textual mínima no período."""
    if has_evidence:
        return text, False
    if "Observação de transparência" in text or "sem evidências textuais" in text.lower():
        return text, True
    suffix = f" {LOW_EVIDENCE_DISCLAIMER}" if text.endswith(".") else f". {LOW_EVIDENCE_DISCLAIMER}"
    return f"{text.strip()}{suffix}", True
