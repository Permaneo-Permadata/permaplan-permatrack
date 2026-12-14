# DevOps — Infraestrutura, CI/CD & Rollback (`SYS-PLAN-SYS-TRACK`)

## 1. Topologia de Containers (`docker-compose.yml`)

Todos os serviços operam na rede bridge isolada `permaplan-net`:
- **`permaplan-db`** (`postgres:16-alpine`): Volume persistente `permaplan_pgdata`, init SQL automático (`001_init_postgres.sql`) e healthcheck `pg_isready`.
- **`permaplan-ia`** (`deploy/Dockerfile.ia-permatrack`): Python 3.12 slim + `uv`, usuário não-root `appuser` (`UID 10001`), porta `8090`, healthcheck `/v1/health`.
- **`permaplan-api`** (`deploy/Dockerfile.api-go`): Build multi-stage Go 1.26 (`CGO_ENABLED=0`) -> Alpine 3.21 com `tzdata` (`America/Sao_Paulo`) e usuário não-root `appuser`, porta `8080`, healthcheck `/api/health`. Possui alias de rede `api-go`.
- **`permaplan-web`** (`deploy/Dockerfile.web`): Build Node 22 (`npm run build`) -> Nginx 1.27 Alpine servindo a SPA na porta `80` (mapeada em `4174:80`).

## 2. Proxy Reverso & Suporte `SSE` (`deploy/nginx.conf`)

O Nginx encaminha `/api/` para `http://api-go:8080/api/` com diretivas obrigatórias para eliminar buffering de `Server-Sent Events`:
```nginx
proxy_http_version 1.1;
proxy_set_header Connection "";
proxy_buffering off;
proxy_cache off;
proxy_read_timeout 86400s;
chunked_transfer_encoding off;
```

## 3. Pipeline de CI/CD (`.github/workflows/ci.yml`)

Disparado em `push` e `pull_request` para `main` e `develop` com 4 jobs paralelos:
1. **`secrets-scan`**: Varredura integral de histórico com `gitleaks/gitleaks-action@v2` (`POL-SEGREDOS`).
2. **`api-go`**: `go vet ./...`, `go test -race -v ./...` e `go build ./...` em Go `1.26`.
3. **`ia-permatrack`**: `uv sync`, `uv run ruff check .` e `uv run pytest -v` em Python `3.12`.
4. **`web`**: `npm ci`, `npx tsc --noEmit` e `npm run build` em Node `22`.

## 4. Blindagem de Segredos (`POL-SEGREDOS`)

- `.gitignore` bloqueia `.env`, `.env.*` (exceto `.env.example`), `*.db`, `*.db-wal`, `*.db-shm`, `*.key`, `*.pem`, `*.jsonl`, `node_modules/`, `.venv/` e `bin/`.
- Nenhum segredo real é versionado; variáveis sensíveis (`POSTGRES_PASSWORD`, `SESSION_SECRET`, `GEMINI_API_KEY`, `GOOGLE_OAUTH_CLIENT_SECRET`) são injetadas em runtime.

## 5. Procedimento de Rollback (`< 2 minutos`)

Em caso de regressão após deploy:
```bash
# 1. Reverter para a tag/imagem anterior estável
git checkout <tag_estavel_anterior>
docker compose up -d --build --no-deps permaplan-api permaplan-web permaplan-ia

# 2. Validar saúde dos 3 serviços (< 30s)
curl -sf http://localhost:8080/api/health
curl -sf http://localhost:8090/v1/health
curl -sfI http://localhost:4174/
```
O volume `permaplan_pgdata` preserva o estado transacional do PostgreSQL 16 entre rollbacks de aplicação.
