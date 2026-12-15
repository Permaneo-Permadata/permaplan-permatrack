# DevOps — Infraestrutura Hardened, CI/CD & Rollback (`SYS-PLAN-SYS-TRACK`)

## 1. Topologia de Containers Hardened (`docker-compose.yml`)

Todos os serviços operam na rede bridge isolada `permaplan-net` com defaults seguros de produção (`AUTH_MODE=production`, `AUTH_ALLOW_HEADER_SWITCH=false`):
- **`permaplan-db`** (`postgres:16-alpine`): Volume persistente `permaplan_pgdata`, init SQL automático (`001_init_postgres.sql`) e healthcheck `pg_isready`. Sem exposição de porta pública.
- **`permaplan-ia`** (`deploy/Dockerfile.ia-permatrack`): Python 3.12 slim + `uv` pinado (`0.6.14`) com extras `.[bigquery]`, usuário não-root `appuser` (`UID 10001`), porta `8090` interna (sem exposição pública) e healthcheck `/v1/health`.
- **`permaplan-api`** (`deploy/Dockerfile.api-go`): Go 1.26 -> Alpine 3.21 com `tzdata` (`America/Sao_Paulo`), usuário não-root `appuser`, `depends_on` com `condition: service_healthy` para `permaplan-db` e `permaplan-ia`, porta vinculada apenas a `127.0.0.1:8080:8080` e healthcheck `/api/health`.
- **`permaplan-web`** (`deploy/Dockerfile.web`): Build Node 22 -> Nginx 1.27 Alpine executando como usuário não-root `nginx` na porta `8080` (mapeada em `4174:8080` como ingresso principal).

## 2. Proxy Reverso, Segurança P0 & Suporte `SSE` (`deploy/nginx.conf`)

O Nginx escuta na porta não-privilegiada `8080`, injeta headers de segurança (`X-Frame-Options: SAMEORIGIN`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`) e encaminha `/api/` para `http://api-go:8080/api/` sem buffering para `Server-Sent Events` (`/api/events`):
```nginx
proxy_http_version 1.1;
proxy_set_header Connection "";
proxy_buffering off;
proxy_cache off;
proxy_read_timeout 86400s;
chunked_transfer_encoding off;
```

## 3. Pipeline de CI/CD Cross-Platform (`.github/workflows/ci.yml`)

Disparado em `push` e `pull_request` para `main` e `develop` com 5 jobs:
1. **`secrets-scan`**: Varredura integral de histórico com `gitleaks/gitleaks-action@v2` (`POL-SEGREDOS`).
2. **`api-go`**: `go vet ./...`, `go test -race -v ./...` e `go build ./...` em Go `1.26`.
3. **`ia-permatrack`**: `uv sync`, `uv run ruff check .` e `uv run pytest -v` em Python `3.12`.
4. **`web`**: `npm ci`, `npx tsc --noEmit` e `npm run build` em Node `22`.
5. **`e2e-full-stack`**: Compila o binário Go Linux, sincroniza o venv Python via `uv`, gera o bundle Vite e executa `node tests/e2e_full_stack.mjs` em `ubuntu-latest` (10 suítes integradas).

## 4. Deploy Produtivo (`piqueclips` vs GCP Cloud Run)

Consulte os templates e comandos completos em [deploy/cloudrun/README_DEPLOY.md](file:///c:/Users/luiz.pinheiro/Desktop/MAIN-V3/PROJETOS/SYS-PLAN-SYS-TRACK/deploy/cloudrun/README_DEPLOY.md).

## 5. Procedimento de Rollback (`< 2 minutos`)

```bash
git checkout <tag_estavel_anterior>
docker compose up -d --build --no-deps permaplan-api permaplan-web permaplan-ia
curl -sf http://127.0.0.1:8080/api/health
curl -sfI http://127.0.0.1:4174/
```
O volume `permaplan_pgdata` preserva o estado transacional do PostgreSQL 16 entre rollbacks de aplicação.
