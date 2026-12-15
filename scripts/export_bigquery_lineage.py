#!/usr/bin/env python3
"""Exportador Determinístico N0: Linhagem PermaPlan/PermaTrack -> JSONL/NDJSON (BigQuery / permadata).

Extrai as 3 tabelas canônicas de linhagem e analytics:
  - `work_items`
  - `issue_activity_ledger`
  - `permatrack_worklogs`

Fontes suportadas:
  - `--demo`: gera massa determinística sintética sem precisar de banco local ou credenciais GCP.
  - `--sqlite-path <path>`: lê do SQLite WAL local (padrão: `apps/api-go/data/permaplan.db`).
  - `--database-url <dsn>`: lê do PostgreSQL 16 (requer `psycopg`).

Modos de saída:
  - `--dry-run` (padrão seguro): grava arquivos `.ndjson` locais em `--output-dir` sem chamar a API do BigQuery.
  - `--load-bigquery`: envia os arquivos `.ndjson` para `<BIGQUERY_PROJECT_ID>.<BIGQUERY_DATASET>.<table>`
    usando `google-cloud-bigquery` (requer ADC ou `GOOGLE_APPLICATION_CREDENTIALS`).
"""

from __future__ import annotations

import argparse
import json
import os
import sqlite3
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence

TABLES: Sequence[str] = (
    "work_items",
    "issue_activity_ledger",
    "permatrack_worklogs",
)

JSON_COLUMNS = {"custom_values", "dependencies", "payload"}


def _normalize_row(row: Dict[str, Any], exported_at: str) -> Dict[str, Any]:
    """Normaliza colunas JSON e anexa metadado `exported_at` para carga no BigQuery."""
    out: Dict[str, Any] = {}
    for key, value in row.items():
        if key in JSON_COLUMNS and isinstance(value, str):
            stripped = value.strip()
            if stripped:
                try:
                    out[key] = json.loads(stripped)
                    continue
                except json.JSONDecodeError:
                    pass
        out[key] = value
    out["exported_at"] = exported_at
    return out


def _generate_demo_rows() -> Dict[str, List[Dict[str, Any]]]:
    """Gera massa determinística N0 para validação offline sem banco ou credenciais GCP."""
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    return {
        "work_items": [
            {
                "id": "wi_demo_001",
                "space_key": "PDTI",
                "code": "PDTI-246",
                "parent_id": None,
                "level": 0,
                "item_type": "Epic",
                "title": "Plataforma DataOps + Linhagem BigQuery V3",
                "area": "Dados & IA",
                "assignee_id": "usr_vp",
                "status": "IN_PROGRESS",
                "priority": "high",
                "start_date": "2026-12-01",
                "due_date": "2026-12-20",
                "estimated_hours": 40.0,
                "direct_hours": 12.5,
                "sla_target_hours": 24.0,
                "active_business_mins": 750,
                "blocked_business_mins": 0,
                "custom_values": {"squad": "DataOps"},
                "dependencies": [],
                "created_at": now,
                "updated_at": now,
            }
        ],
        "issue_activity_ledger": [
            {
                "id": "led_demo_001",
                "space_key": "PDTI",
                "item_id": "wi_demo_001",
                "actor_id": "usr_vp",
                "event_type": "status_changed",
                "field_name": "status",
                "from_value": "TODO",
                "to_value": "IN_PROGRESS",
                "note": "Iniciando ingestão incremental BigQuery",
                "payload": {"source": "demo"},
                "created_at": now,
            }
        ],
        "permatrack_worklogs": [
            {
                "id": "wl_demo_001",
                "space_key": "PDTI",
                "item_id": "wi_demo_001",
                "assignee_id": "usr_vp",
                "work_date": now[:10],
                "active_business_mins": 240,
                "blocked_business_mins": 0,
                "suggested_hours": 4.0,
                "allocated_hours": 4.0,
                "applied_hours": 4.0,
                "sla_status": "on_track",
                "ai_justification": "Execução da esteira de exportação BigQuery em PDTI-246.",
                "final_justification": "Execução da esteira de exportação BigQuery em PDTI-246.",
                "approval_status": "confirmed_by_user",
                "approved_by": None,
                "created_at": now,
                "updated_at": now,
            }
        ],
    }


def _fetch_from_sqlite(sqlite_path: Path) -> Dict[str, List[Dict[str, Any]]]:
    """Lê as tabelas de linhagem do SQLite WAL local."""
    if not sqlite_path.exists():
        raise FileNotFoundError(f"Banco SQLite não encontrado: {sqlite_path}")
    conn = sqlite3.connect(str(sqlite_path))
    conn.row_factory = sqlite3.Row
    result: Dict[str, List[Dict[str, Any]]] = {}
    try:
        for table in TABLES:
            rows = conn.execute(f"SELECT * FROM {table}").fetchall()
            result[table] = [dict(r) for r in rows]
    finally:
        conn.close()
    return result


def _fetch_from_postgres(database_url: str) -> Dict[str, List[Dict[str, Any]]]:
    """Lê as tabelas de linhagem do PostgreSQL 16."""
    try:
        import psycopg
        from psycopg.rows import dict_row
    except ImportError as exc:
        raise RuntimeError(
            "Leitura via --database-url requer `psycopg` instalado (ou use --sqlite-path / --demo)."
        ) from exc

    result: Dict[str, List[Dict[str, Any]]] = {}
    with psycopg.connect(database_url, row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            for table in TABLES:
                cur.execute(f"SELECT * FROM {table}")
                result[table] = list(cur.fetchall())
    return result


def write_ndjson_files(
    data: Dict[str, List[Dict[str, Any]]],
    output_dir: Path,
    exported_at: str,
) -> Dict[str, Dict[str, Any]]:
    """Escreve arquivos NDJSON prontos para `bq load --source_format=NEWLINE_DELIMITED_JSON`."""
    output_dir.mkdir(parents=True, exist_ok=True)
    summary: Dict[str, Dict[str, Any]] = {}
    for table in TABLES:
        rows = data.get(table, [])
        out_file = output_dir / f"{table}.ndjson"
        with out_file.open("w", encoding="utf-8") as fh:
            for row in rows:
                normalized = _normalize_row(row, exported_at=exported_at)
                fh.write(json.dumps(normalized, ensure_ascii=False, default=str) + "\n")
        summary[table] = {
            "rows": len(rows),
            "file": str(out_file),
        }
    return summary


def load_to_bigquery(
    summary: Dict[str, Dict[str, Any]],
    *,
    project_id: str,
    dataset_id: str,
) -> Dict[str, Any]:
    """Carrega os arquivos NDJSON gerados para o BigQuery (`permadata`)."""
    try:
        from google.cloud import bigquery
    except ImportError as exc:
        raise RuntimeError(
            "Carga BigQuery requer `google-cloud-bigquery` instalado (`pip install .[bigquery]`)."
        ) from exc

    client = bigquery.Client(project=project_id)
    loaded: Dict[str, Any] = {}
    for table, info in summary.items():
        table_ref = f"{project_id}.{dataset_id}.{table}"
        job_config = bigquery.LoadJobConfig(
            source_format=bigquery.SourceFormat.NEWLINE_DELIMITED_JSON,
            autodetect=True,
            write_disposition=bigquery.WriteDisposition.WRITE_TRUNCATE,
        )
        with open(info["file"], "rb") as source_file:
            job = client.load_table_from_file(source_file, table_ref, job_config=job_config)
        job.result()
        loaded[table] = {"table": table_ref, "rows": info["rows"], "job_id": job.job_id}
    return loaded


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(
        description="Exportador N0 de Linhagem (work_items, issue_activity_ledger, permatrack_worklogs) para BigQuery/NDJSON"
    )
    parser.add_argument(
        "--sqlite-path",
        type=str,
        default=os.environ.get("SQLITE_PATH", "./apps/api-go/data/permaplan.db"),
        help="Caminho do SQLite WAL local.",
    )
    parser.add_argument(
        "--database-url",
        type=str,
        default=None,
        help="DSN PostgreSQL (se informado, sobrepõe --sqlite-path).",
    )
    parser.add_argument(
        "--output-dir",
        type=str,
        default="./data/bigquery_export",
        help="Diretório de saída dos arquivos `.ndjson`.",
    )
    parser.add_argument(
        "--demo",
        action="store_true",
        help="Gera massa determinística sintética sem precisar de banco ou credenciais GCP.",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        default=True,
        help="Gera e valida arquivos NDJSON localmente sem enviar ao BigQuery (padrão).",
    )
    parser.add_argument(
        "--load-bigquery",
        action="store_true",
        help="Executa carga real no BigQuery (requer BIGQUERY_PROJECT_ID, BIGQUERY_DATASET e ADC).",
    )

    args = parser.parse_args(argv)
    exported_at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    if args.demo:
        source_mode = "demo"
        data = _generate_demo_rows()
    elif args.database_url:
        source_mode = "postgres"
        data = _fetch_from_postgres(args.database_url)
    else:
        source_mode = f"sqlite:{args.sqlite_path}"
        data = _fetch_from_sqlite(Path(args.sqlite_path))

    summary = write_ndjson_files(data, Path(args.output_dir), exported_at=exported_at)
    report: Dict[str, Any] = {
        "ok": True,
        "mode": "load-bigquery" if args.load_bigquery else "dry-run",
        "source": source_mode,
        "exported_at": exported_at,
        "tables": summary,
    }

    if args.load_bigquery:
        project_id = (os.environ.get("BIGQUERY_PROJECT_ID") or "").strip()
        dataset_id = (os.environ.get("BIGQUERY_DATASET") or "permadata_permaplan").strip()
        if not project_id:
            print("[ERRO] BIGQUERY_PROJECT_ID não definido para --load-bigquery.", file=sys.stderr)
            return 2
        report["bigquery"] = load_to_bigquery(summary, project_id=project_id, dataset_id=dataset_id)

    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
