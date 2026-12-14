"""Sincronizador do Diretório Corporativo `@grupopermaneo.com.br`.

Ordem de resolução quando acionado explicitamente pelo Main Admin:
1. Google Workspace Admin Directory API (`admin.googleapis.com/admin/directory/v1/users`)
   se a credencial possuir escopo/delegação `admin.directory.user.readonly`.
2. Snapshot oficial da TI/IAOps no BigQuery (`permadata-455520.iaops_ti.raw_jumpcloud_users`),
   sincronizado diariamente a partir do JumpCloud/Google Workspace (~12,5 KB processados).
3. Fallback determinístico local com as contas nominais verificadas em `permai-agentes` IAM
   e `terraform_project/envs/prod/locals.tf` quando `IA_FORCE_DETERMINISTIC=true`.
"""

from __future__ import annotations

import os
from typing import Any, Dict, List

VERIFIED_NOMINAL_USERS: List[Dict[str, Any]] = [
    {"email": "vinicius.pinheiro@grupopermaneo.com.br", "name": "Vinicius Pinheiro", "area": "Dados & IA", "job_title": "Head de Dados & IAOps", "active": True},
    {"email": "guilherme.pandur@grupopermaneo.com.br", "name": "Guilherme Pandur", "area": "Governança Dados", "job_title": "Head de Governança de Dados", "active": True},
    {"email": "claudio.brum@grupopermaneo.com.br", "name": "Claudio Brum", "area": "Dados & IA", "job_title": "Engenheiro de Dados & IA", "active": True},
    {"email": "vinicius.nascimento@grupopermaneo.com.br", "name": "Vinicius Nascimento", "area": "Dados & IA", "job_title": "Engenheiro de Dados", "active": True},
    {"email": "isabela.portella@grupopermaneo.com.br", "name": "Isabela Portella", "area": "Dados & IA", "job_title": "Engenheira de Dados Júnior", "active": True},
    {"email": "yuri.nogueira@grupopermaneo.com.br", "name": "Yuri Nogueira", "area": "Dados & IA", "job_title": "Engenheiro de Dados", "active": True},
    {"email": "lucas.silva@grupopermaneo.com.br", "name": "Lucas Pedroso da Silva", "area": "Dados & IA", "job_title": "Engenheiro de Dados", "active": True},
    {"email": "lucas.abraao@grupopermaneo.com.br", "name": "Lucas Abraão", "area": "Dados & IA", "job_title": "Engenheiro de Dados", "active": True},
    {"email": "larissa.andrade@grupopermaneo.com.br", "name": "Larissa Andrade", "area": "Comercial", "job_title": "Comercial", "active": True},
    {"email": "victoria.vasconcelos@grupopermaneo.com.br", "name": "Victoria Vasconcelos", "area": "Comercial", "job_title": "Comercial", "active": True},
    {"email": "larissa.moura@grupopermaneo.com.br", "name": "Larissa Moura", "area": "Compras", "job_title": "Analista de Compras", "active": True},
    {"email": "vinicius.mocelin@grupopermaneo.com.br", "name": "Vinicius Mocelin", "area": "Compras", "job_title": "Gerente de Compras", "active": True},
    {"email": "felipe.sousa@grupopermaneo.com.br", "name": "Felipe Sousa", "area": "GPP", "job_title": "GPP", "active": True},
    {"email": "fernando.braga@grupopermaneo.com.br", "name": "Fernando Braga", "area": "GPP", "job_title": "GPP", "active": True},
    {"email": "myllena.silva@grupopermaneo.com.br", "name": "Myllena Silva", "area": "CRM", "job_title": "Gestora de CRM", "active": True},
    {"email": "caroline.macedo@grupopermaneo.com.br", "name": "Caroline Macedo", "area": "CRM", "job_title": "Analista de CRM", "active": True},
    {"email": "raquel.albergaria@grupopermaneo.com.br", "name": "Raquel Albergaria", "area": "CRM", "job_title": "Analista de CRM", "active": True},
]


def fetch_corporate_directory(domain: str = "grupopermaneo.com.br") -> Dict[str, Any]:
    """Consulta o diretório corporativo oficial `@grupopermaneo.com.br`."""
    if os.environ.get("IA_FORCE_DETERMINISTIC", "").strip().lower() in ("1", "true", "yes"):
        return {
            "source": "local_iam_verified",
            "bytes_processed": 0,
            "users": VERIFIED_NOMINAL_USERS,
        }

    import google.auth
    from google.auth.transport.requests import AuthorizedSession

    quota_project = os.environ.get("GOOGLE_CLOUD_QUOTA_PROJECT", "permai-agentes").strip() or "permai-agentes"

    # 1. Tentativa direta via Google Admin Directory API (quando há delegação Admin Console)
    try:
        creds_dir, _ = google.auth.default(
            scopes=["https://www.googleapis.com/auth/admin.directory.user.readonly"]
        )
        sess_dir = AuthorizedSession(creds_dir)
        sess_dir.headers["X-Goog-User-Project"] = quota_project
        users_out: List[Dict[str, Any]] = []
        page_token = ""
        dir_ok = False
        while True:
            url = f"https://admin.googleapis.com/admin/directory/v1/users?domain={domain}&maxResults=500"
            if page_token:
                url += f"&pageToken={page_token}"
            resp = sess_dir.get(url, timeout=12)
            if resp.status_code != 200:
                break
            dir_ok = True
            payload = resp.json()
            for u in payload.get("users", []):
                email = str(u.get("primaryEmail") or "").strip().lower()
                if not email.endswith(f"@{domain}"):
                    continue
                full_name = str((u.get("name") or {}).get("fullName") or "").strip()
                orgs = u.get("organizations") or []
                dept = ""
                title = ""
                if isinstance(orgs, list) and orgs:
                    dept = str(orgs[0].get("department") or "").strip()
                    title = str(orgs[0].get("title") or "").strip()
                suspended = bool(u.get("suspended", False)) or bool(u.get("archived", False))
                users_out.append(
                    {
                        "email": email,
                        "name": full_name,
                        "area": dept or "Corporativo",
                        "job_title": title,
                        "active": not suspended,
                    }
                )
            page_token = str(payload.get("nextPageToken") or "").strip()
            if not page_token:
                break
        if dir_ok and users_out:
            return {
                "source": "google_workspace_admin_api",
                "bytes_processed": 0,
                "users": users_out,
            }
    except Exception:
        pass

    # 2. Snapshot oficial TI JumpCloud / Google Workspace no BigQuery (iaops_ti.raw_jumpcloud_users)
    creds_bq, _ = google.auth.default(scopes=["https://www.googleapis.com/auth/cloud-platform"])
    sess_bq = AuthorizedSession(creds_bq)
    sess_bq.headers["X-Goog-User-Project"] = quota_project

    sql = f"""
    SELECT
      LOWER(TRIM(email)) AS email,
      TRIM(CONCAT(IFNULL(firstname, ''), ' ', IFNULL(lastname, ''))) AS full_name,
      IFNULL(NULLIF(TRIM(department), ''), 'Corporativo') AS department,
      IFNULL(TRIM(job_title), '') AS job_title,
      (UPPER(IFNULL(state, '')) = 'ACTIVATED' AND IFNULL(suspended, FALSE) = FALSE) AS is_active
    FROM `permadata-455520.iaops_ti.raw_jumpcloud_users`
    WHERE extracted_at = (SELECT MAX(extracted_at) FROM `permadata-455520.iaops_ti.raw_jumpcloud_users`)
      AND LOWER(TRIM(email)) LIKE '%@{domain}'
    ORDER BY full_name ASC, email ASC
    """
    resp_bq = sess_bq.post(
        f"https://bigquery.googleapis.com/bigquery/v2/projects/{quota_project}/queries",
        json={"query": sql, "useLegacySql": False, "timeoutMs": 15000},
        timeout=18,
    )
    if resp_bq.status_code != 200:
        raise RuntimeError(f"Falha ao consultar snapshot Workspace/JumpCloud ({resp_bq.status_code}): {resp_bq.text[:240]}")

    bq_data = resp_bq.json()
    bytes_proc = int(bq_data.get("totalBytesProcessed") or 0)
    rows = bq_data.get("rows") or []
    parsed_users: List[Dict[str, Any]] = []
    for r in rows:
        f = r.get("f") or []
        if len(f) < 5:
            continue
        email = str(f[0].get("v") or "").strip().lower()
        name = str(f[1].get("v") or "").strip()
        dept = str(f[2].get("v") or "Corporativo").strip()
        jtitle = str(f[3].get("v") or "").strip()
        raw_active = str(f[4].get("v") or "").strip().lower()
        is_active = raw_active in ("true", "1")
        if email:
            parsed_users.append(
                {
                    "email": email,
                    "name": name,
                    "area": dept or "Corporativo",
                    "job_title": jtitle,
                    "active": is_active,
                }
            )

    return {
        "source": "bigquery_iaops_ti_jumpcloud_workspace",
        "bytes_processed": bytes_proc,
        "users": parsed_users,
    }
