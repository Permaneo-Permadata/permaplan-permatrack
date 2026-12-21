# Guia de Deploy Produtivo — PermaPlan + PermaTrack no PermaHub (GCP `backoffice-permahub`)

Topologia oficial de produção integrada ao **Portal PermaHub** (`https://permahub.com.br/perma-plan`), projeto GCP **`backoffice-permahub`**, região **`southamerica-east1`**, banco de dados no **Supabase dedicado (`permaplan-prod`)**.

---

## 1. Secrets no Google Cloud Secret Manager (`backoffice-permahub`)

Crie os secrets abaixo antes do primeiro deploy:
- `cd-permaplan-database-url`: Session Pooler URI do Supabase (`postgresql://postgres.<ref>:<SENHA>@aws-0-sa-east-1.pooler.supabase.com:5432/postgres?sslmode=require`)
- `cd-permaplan-db-ca-cert`: Certificado CA SSL baixado do painel do Supabase
- `permaplan-supabase-service-role-key`: Chave **Secret key** (`service_role`) do projeto Supabase `permaplan-prod`
- `permaplan-session-secret`: String aleatória >= 32 chars
- `node-auth-token`: Já existente no projeto (PAT GitHub com `read:packages` para `@permaneo-backoffice/sso-sdk`)

> **IA via Vertex AI:** Não precisa de `GEMINI_API_KEY` — o serviço `permahub-modulo-permaplan-ia` usa `GOOGLE_GENAI_USE_VERTEXAI=true` + ADC da Service Account do Cloud Run (com `roles/aiplatform.user`).

---

## 2. Provisionamento Inicial dos 3 Serviços Cloud Run (`southamerica-east1`)

```bash
PROJECT_ID="backoffice-permahub"
REGION="southamerica-east1"
REPO="southamerica-east1-docker.pkg.dev/${PROJECT_ID}/cloud-run-source-deploy"

# 1. Serviço IA (interno + Vertex AI via ADC, sem API key)
gcloud run deploy permahub-modulo-permaplan-ia \
  --project="${PROJECT_ID}" \
  --region="${REGION}" \
  --image="${REPO}/permahub-modulo-permaplan-ia:latest" \
  --port=8090 \
  --ingress=internal \
  --no-allow-unauthenticated \
  --set-env-vars="GOOGLE_GENAI_USE_VERTEXAI=true,GOOGLE_CLOUD_PROJECT=${PROJECT_ID},GOOGLE_CLOUD_LOCATION=us-central1,GEMINI_MODEL=gemini-4-hydrogen,OTEL_SERVICE_NAME=permahub-modulo-permaplan-ia,GCP_PROJECT_ID=${PROJECT_ID}"

IA_URL=$(gcloud run services describe permahub-modulo-permaplan-ia --project="${PROJECT_ID}" --region="${REGION}" --format="value(status.url)")

# 2. Core API Go 1.26 (interno + timeout 3600s para SSE + scale-to-zero / cold start)
gcloud run deploy permahub-modulo-permaplan-api \
  --project="${PROJECT_ID}" \
  --region="${REGION}" \
  --image="${REPO}/permahub-modulo-permaplan-api:latest" \
  --port=8080 \
  --ingress=internal \
  --no-allow-unauthenticated \
  --timeout=3600 \
  --min-instances=0 \
  --set-env-vars="AUTH_MODE=production,AUTH_ALLOW_HEADER_SWITCH=false,SKIP_EMBEDDED_MIGRATION=true,SEED_DEMO_DATA=false,IA_SERVICE_URL=${IA_URL},GCP_PROJECT_ID=${PROJECT_ID}" \
  --set-secrets="DATABASE_URL=cd-permaplan-database-url:latest,SESSION_SECRET=permaplan-session-secret:latest"

API_URL=$(gcloud run services describe permahub-modulo-permaplan-api --project="${PROJECT_ID}" --region="${REGION}" --format="value(status.url)")

# 3. Thin BFF Node + SPA React 19 (@permaneo-backoffice/sso-sdk)
gcloud run deploy permahub-modulo-permaplan-web \
  --project="${PROJECT_ID}" \
  --region="${REGION}" \
  --image="${REPO}/permahub-modulo-permaplan-web:latest" \
  --port=8080 \
  --ingress=internal-and-cloud-load-balancing \
  --allow-unauthenticated \
  --timeout=3600 \
  --set-env-vars="BASE_PATH=/perma-plan,PUBLIC_ORIGIN=https://permahub.com.br/perma-plan,PORTAL_URL=https://permahub.com.br,PORTAL_ISSUER=https://permahub.com.br,API_UPSTREAM_URL=${API_URL},SUPABASE_URL=https://<PROJECT_REF>.supabase.co,GCP_PROJECT_ID=${PROJECT_ID},OTEL_SERVICE_NAME=permahub-modulo-permaplan-web" \
  --set-secrets="SUPABASE_SERVICE_ROLE_KEY=permaplan-supabase-service-role-key:latest"
```

---

## 3. Load Balancer (`permahub-lb`) + Serverless NEG

```bash
# 1. Serverless NEG
gcloud compute network-endpoint-groups create permahub-permaplan-neg \
  --project=backoffice-permahub \
  --region=southamerica-east1 \
  --network-endpoint-type=serverless \
  --cloud-run-service=permahub-modulo-permaplan-web

# 2. Backend Service (timeout 3600s para SSE)
gcloud compute backend-services create permahub-permaplan-backend \
  --project=backoffice-permahub \
  --global \
  --load-balancing-scheme=EXTERNAL_MANAGED \
  --protocol=HTTPS \
  --timeout=3600

gcloud compute backend-services add-backend permahub-permaplan-backend \
  --project=backoffice-permahub \
  --global \
  --network-endpoint-group=permahub-permaplan-neg \
  --network-endpoint-group-region=southamerica-east1

# 3. Atualizar URL Map permahub-lb (usando infra_permahub_lb.yaml atualizado)
gcloud compute url-maps import permahub-lb \
  --project=backoffice-permahub \
  --source=../../infra_permahub_lb.yaml \
  --global
```

---

## 4. Cadastro e Ativação no Portal (`public.modulos`)

No SQL Editor do **Supabase do Portal**:
```sql
-- 1. Cadastrar inicialmente em desenvolvimento
select public.catalogo_inserir_modulo(
  'perma-plan',
  'PermaPlan',
  'Planejamento Ágil, Gantt CPM e Apontamento de Horas IA (PermaTrack)'
);

-- 2. Após validar /perma-plan/api/health, /perma-plan/api/sso/acesso e /perma-plan/auth/sso:
select public.catalogo_definir_url('perma-plan', 'https://permahub.com.br/perma-plan');
select public.catalogo_ativar_modulo('perma-plan');
```
