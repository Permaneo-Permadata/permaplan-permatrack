# Guia de Deploy Produtivo — PermaPlan + PermaTrack (`SYS-PLAN-SYS-TRACK`)

Este guia compara as duas topologias produtivas homologadas para o **Gate 2**:
1. **Opção A — VM Dedicada `piqueclips` (Docker Compose + Nginx + PostgreSQL 16)**
2. **Opção B — GCP Cloud Run + Cloud SQL (Serverless Multi-Container)**

---

## Opção A: VM `piqueclips` (Docker Compose Hardened)

Indicada para operação interna rápida com estado local persistente em volume Docker e custo fixo previsível.

### 1. Pré-requisitos e Segredos
```bash
cp .env.example .env
# Preencha no .env (NUNCA versione):
# - POSTGRES_PASSWORD (mín. 24 chars aleatórios)
# - SESSION_SECRET (mín. 32 chars aleatórios)
# - AUTH_MODE=production
# - AUTH_ALLOW_HEADER_SWITCH=false
# - GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET
# - GEMINI_API_KEY (ou credenciais Vertex AI)
```

### 2. Subida & Validação (< 2 minutos)
```bash
docker compose up -d --build
docker compose ps
```
- **Ingresso único:** `permaplan-web` (Nginx não-root na porta `8080`, exposta em `4174:8080`, com headers `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy` e `proxy_buffering off` para `/api/events` SSE).
- **Serviços internos isolados:** `permaplan-ia` (`:8090` sem exposição pública) e `permaplan-db` (`:5432`).
- **API Go:** restrita a `127.0.0.1:8080` no host para diagnóstico local; todo tráfego externo entra pelo Nginx.

### 3. Rollback Rápido (< 2 minutos)
```bash
git checkout <tag_estavel_anterior>
docker compose up -d --build --no-deps permaplan-api permaplan-web permaplan-ia
curl -sf http://127.0.0.1:8080/api/health
curl -sfI http://127.0.0.1:4174/
```

---

## Opção B: GCP Cloud Run + Cloud SQL (Produção Escalável)

Indicada para alta disponibilidade gerenciada, IAM nativo via Secret Manager e integração direta com BigQuery (`permadata`).

### 1. Arquitetura de Serviços Cloud Run
| Serviço Cloud Run | Dockerfile | Porta | Exposição | Observações |
|---|---|---|---|---|
| `permaplan-ia` | `deploy/Dockerfile.ia-permatrack` | `8090` | `--ingress internal` | Recebe apenas tráfego da VPC / `permaplan-api`. |
| `permaplan-api` | `deploy/Dockerfile.api-go` | `8080` | `--ingress internal-and-cloud-load-balancing` | Conecta ao Cloud SQL via Unix socket (`/cloudsql/...`), `--timeout=3600` para SSE. |
| `permaplan-web` | `deploy/Dockerfile.web` | `8080` | `--allow-unauthenticated` | Nginx não-root na porta `8080`; ajustar `proxy_pass` para URL interna do `permaplan-api` ou usar Cloud Load Balancer roteando `/api/*`. |

### 2. Template de Deploy (`gcloud`)
```bash
PROJECT_ID="permai-agentes"
REGION="southamerica-east1"
REPO="southamerica-east1-docker.pkg.dev/${PROJECT_ID}/permaneo"

# 1. Build & Push das imagens
gcloud builds submit --tag "${REPO}/permaplan-ia:v3" -f deploy/Dockerfile.ia-permatrack .
gcloud builds submit --tag "${REPO}/permaplan-api:v3" -f deploy/Dockerfile.api-go .
gcloud builds submit --tag "${REPO}/permaplan-web:v3" -f deploy/Dockerfile.web .

# 2. Deploy IA (interno)
gcloud run deploy permaplan-ia \
  --image "${REPO}/permaplan-ia:v3" \
  --region "${REGION}" \
  --port 8090 \
  --ingress internal \
  --no-allow-unauthenticated \
  --set-env-vars "GEMINI_MODEL=gemini-4-hydrogen,OTEL_SERVICE_NAME=ia-permatrack" \
  --set-secrets "GEMINI_API_KEY=permaplan-gemini-key:latest"

# 3. Deploy Core API Go (SSE timeout estendido + Cloud SQL)
gcloud run deploy permaplan-api \
  --image "${REPO}/permaplan-api:v3" \
  --region "${REGION}" \
  --port 8080 \
  --timeout 3600 \
  --set-env-vars "AUTH_MODE=production,AUTH_ALLOW_HEADER_SWITCH=false" \
  --set-secrets "DATABASE_URL=permaplan-db-url:latest,SESSION_SECRET=permaplan-session-secret:latest,GOOGLE_OAUTH_CLIENT_SECRET=permaplan-oauth-secret:latest"

# 4. Deploy Frontend Nginx (não-root :8080)
gcloud run deploy permaplan-web \
  --image "${REPO}/permaplan-web:v3" \
  --region "${REGION}" \
  --port 8080 \
  --allow-unauthenticated
```

### 3. Notas Críticas para SSE no Cloud Run
- Configure `--timeout=3600` (máximo 60 min por conexão HTTP/SSE) e `--min-instances=1` no `permaplan-api` para evitar cold-start em reconexões `EventSource`.
- No Cloud Load Balancer (se usado na frente de `/api/*`), habilite HTTP/2 e desative compression/buffering para `text/event-stream`.
