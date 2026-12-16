# ADR-002: Estratégia Mobile — V1 (Web Mobile-First + PWA) e Ponte Arquitetural para App Nativo (Nível 4/5)

- **Status:** Aceita (V1 em implementação) · Fase Futura planejada (sob gatilhos de adoção)
- **Data:** 2026-12-15
- **Squads Responsáveis:** `BOT_DEVOPS_SQUAD`, `BOT_IAOPS_SQUAD`, `BOT_DATA_SQUAD`
- **Escopo:** Permaneo PermaPlan (`SYS-PLAN-SYS-TRACK`) — Frontend Web (`apps/web`), Backend Go (`apps/api-go`), Edge Proxy (`deploy/nginx.conf`)

---

## 1. Contexto

A operação do **PermaPlan** concentra planejamento estratégico, acompanhamento de OKRs/Planos/Tarefas, gestão de impedimentos (`BLOCKED`) e monitoramento de SLA em tempo real via Server-Sent Events (`/api/events`). Usuários executivos e lideranças de squad precisam consultar status, desbloquear cards e acompanhar alertas críticos em movimento (smartphones iOS e Android), sem comprometer a experiência Desktop nem gerar custos fixos prematuros ou retrabalho de autenticação/infraestrutura.

---

## 2. Decisão Atual (V1 — Nível 1 + Nível 2)

Adotamos na **V1** uma arquitetura **Web Mobile-First + PWA Instalável**, com **`OPEX R$ 0`** adicional e **zero regressão no fluxo Desktop**:

1. **Camada Responsiva & Modo Executivo (`Nível 1`):**
   - Folha de estilos dedicada (`apps/web/src/styles/mobile.css`) com breakpoints mobile-first, alvos táteis adequados (`>= 44px`) e isolamento completo das regras de layout Desktop.
   - **Bottom Navigation** para navegação polegar-friendly nas visões principais em viewports móveis.
   - **Rota `/m` (Executive Mode):** visão enxuta orientada a decisão rápida (cards bloqueados, itens com risco de SLA e pendências imediatas).
2. **PWA Instalável & Ciclo de Vida Seguro (`Nível 2`):**
   - `manifest.webmanifest` configurado com `default_type application/manifest+json` e ícones sob `/brand/` (`Cache-Control: public, max-age=86400`).
   - Service Worker (`sw.js`) servido com `Cache-Control: no-cache, no-store, must-revalidate` em `deploy/nginx.conf` (preservando os headers de segurança P0 `X-Frame-Options`, `X-Content-Type-Options` e `Referrer-Policy` em todos os blocos `location`).
   - **Política `NetworkOnly` obrigatória para `/api/*`:** o Service Worker nunca cacheia respostas de API nem intercepta streams SSE (`/api/events`), evitando dados obsoletos e travamento de conexões persistentes.
   - **Reconexão resiliente de SSE:** listeners no evento `visibilitychange` reiniciam a assinatura `EventSource` quando o app PWA volta do background no iOS/Android.

### Consequências da V1
- **Positivas:** Entrega imediata via browser/Home Screen, atualização contínua sem revisão de loja, `OPEX R$ 0`, mesma base React/Vite e mesma camada de sessão/CORS.
- **Limitações aceitas na V1:** Ausência de Push Notifications nativas em background quando o PWA está fechado (especialmente no iOS fora da Home Screen) e dependência de conectividade para mutações em tempo real.

---

## 3. Ponte Arquitetural para a Fase Futura (App Profissional — Nível 4/5)

Quando os gatilhos objetivos da Seção 4 forem atingidos, o ecossistema evoluirá para um **App Nativo Profissional (React Native / Expo ou nativo iOS/Android)** para toda a equipe, aproveitando diretamente os contratos já preparados no backend Go:

### 3.1. Autenticação Nativa sem WebView Bloqueado
O Google OAuth bloqueia fluxos em WebViews embarcadas (`disallowed_useragent`). O backend `apps/api-go` já elimina esse obstáculo em `apps/api-go/internal/handlers/auth.go`:
- **Suporte nativo a Bearer Token:** `authenticateRequest` aceita `Authorization: Bearer <token>` (resolvido via `a.store.GetUserBySession(ctx, tok, now)`), além do cookie `HttpOnly` `permaplan_session` usado na web.
- **Troca de ID Token nativa:** o app móvel usará o **Google Sign-In SDK nativo** (iOS/Android) para obter o `credential` (ID Token OIDC) e enviá-lo para `handleGoogleAuth`, que já valida o token em `verifyGoogleIDToken` via `https://oauth2.googleapis.com/tokeninfo` conferindo `email_verified` e `aud` (`GOOGLE_CLIENT_ID`), retornando `{ "ok": true, "token": "pms_...", "user": ... }` em `issueSessionResponse`.
- **Armazenamento seguro:** o token `pms_*` será persistido no **Keychain (iOS)** / **Keystore (Android)** e injetado via `Authorization: Bearer`.

### 3.2. Push Notifications (FCM / APNs) — Schema Proposto
Para alertas proativos mesmo com o app fechado, será adicionada a tabela `user_push_devices` no PostgreSQL:

```sql
CREATE TABLE user_push_devices (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    platform    TEXT NOT NULL CHECK (platform IN ('ios', 'android')),
    token       TEXT NOT NULL UNIQUE,
    app_version TEXT NOT NULL,
    active      BOOLEAN NOT NULL DEFAULT TRUE,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_user_push_devices_user_active
    ON user_push_devices (user_id)
    WHERE active = TRUE;
```

- **Gatilhos de disparo (workers/event bus do Core Go):**
  1. Transição de tarefa/plano para status **`BLOCKED`** (notificando responsáveis, líderes de squad e watchers).
  2. **Risco de SLA `>= 80%`** do prazo consumido sem conclusão.
- **Entrega:** Firebase Cloud Messaging (FCM) para Android e APNs (direto ou via FCM) para iOS, com desativação automática (`active = FALSE`) em respostas `Unregistered` / `BadDeviceToken`.

### 3.3. Endpoint Consolidado & Estratégia Offline-First
- **Endpoint agregado `GET /api/mobile/executive-summary`:**
  - Retorna em uma única chamada HTTP payload enxuto (contadores de saúde por espaço, itens `BLOCKED`, alertas de SLA `>= 80%` e top ações pendentes do usuário), reduzindo round-trips em redes 4G/instáveis e servindo de snapshot para cache offline.
- **Estratégia Offline-First no App:**
  - Persistência local em **SQLite** (leitura instantânea no cold start).
  - **Fila de mutações idempotentes:** alterações offline (ex.: comentários, checklists, mudança de status) são enfileiradas localmente com cabeçalho **`Idempotency-Key`** (UUID v4 por intenção) e sincronizadas em background ao recuperar rede, garantindo ausência de duplicação no backend Go.

### 3.4. Governança de Distribuição, CI/CD & Observabilidade Mobile
- **Distribuição Corporativa / Pública:**
  - **iOS:** Apple Developer Program + distribuição via **Apple Business Manager (Unlisted App)** para acesso restrito à equipe Permaneo sem fricção de revisão pública prolongada, ou **App Store** caso abra para parceiros externos.
  - **Android:** **Google Play** (Internal Testing / Managed Google Play corporativo ou faixa de produção fechada).
- **Esteira CI/CD:** automação de builds, assinatura (certificates/provisioning profiles) e submissão contínua via **Fastlane** ou **EAS Build/Submit** integrada ao GitHub Actions.
- **Observabilidade & Crash Reporting:** **Sentry** ou **Firebase Crashlytics** com source maps/dSYMs por release e correlação de `app_version` + `user_id` (sem exposição de segredos ou PII sensível).

---

## 4. Gatilhos Objetivos para Iniciar a Fase Futura (Nível 4/5)

A transição da V1 (PWA) para o desenvolvimento do App Nativo só é autorizada quando **pelo menos 2 dos 4 gatilhos** abaixo forem sustentados por **30 dias consecutivos**:

| # | Indicador (KPI de Adoção PWA) | Limiar de Autorização |
|---|---|---|
| 1 | **Adoção Móvel Recorrente (WAU Mobile)** | `>= 60%` dos usuários ativos semanais acessam via mobile (`/m` ou PWA instalado) ao menos 3x/semana |
| 2 | **Instalações PWA na Home Screen** | `>= 50%` da equipe ativa com PWA instalado (`display-mode: standalone`) |
| 3 | **SLA de Resposta a Bloqueios (`BLOCKED`)** | Tempo médio de resposta a eventos `BLOCKED` em horário comercial `> 2h` por ausência de Push nativo em background |
| 4 | **Demanda de Operação em Campo / Offline** | `>= 20%` das sessões móveis reportando falhas de rede/4G ou necessidade explícita de operação offline-first |

Enquanto esses gatilhos não forem atingidos, o investimento permanece focado na estabilidade, velocidade e ergonomia da V1 (`Web Mobile-First + PWA`).
