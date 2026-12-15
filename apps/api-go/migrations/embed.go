package migrations

import _ "embed"

// InitPostgresSQL embeds the canonical PostgreSQL schema migration inside the binary.
//
//go:embed 001_init_postgres.sql
var InitPostgresSQL string
