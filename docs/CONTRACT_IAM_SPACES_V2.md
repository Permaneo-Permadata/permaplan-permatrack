# CONTRATO OFICIAL IAM GOOGLE + MULTI-ESPAÇO ISOLADO + PERSONALIZAÇÃO NO-CODE (V2)

## 1. Hierarquia Global vs. Por Espaço

### 1.1 Main Admins Globais (Imutáveis)
Apenas **dois e-mails** possuem papel global `MAIN ADMIN` (`is_main_admin: true`):
- `vinicius.pinheiro@grupopermaneo.com.br` (`usr_vp`)
- `guilherme.pandur@grupopermaneo.com.br` (`usr_gp`)

**Regras Inegociáveis:**
1. Somente `MAIN ADMIN` pode criar ou arquivar Espaços (`POST /api/spaces`, `DELETE /api/spaces/{spaceKey}`).
2. Somente `MAIN ADMIN` pode delegar ou revogar `space_admin` (Admin / Co-Owner do Espaço) por e-mail corporativo.
3. `MAIN ADMIN` possui acesso total (`my_role: "main_admin"`) em **todos os espaços** automaticamente.
4. **Proteção Imutável (`HTTP 403`):** Nenhum `space_admin` ou endpoint pode alterar, desativar, rebaixar ou remover `vinicius.pinheiro@grupopermaneo.com.br` ou `guilherme.pandur@grupopermaneo.com.br`.

### 1.2 Papéis Dentro de Cada Espaço (`space_memberships`)
Vínculo persistido por `(space_key, LOWER(user_email))`:
- `space_admin` (**Admin / Co-Owner do Espaço** — rank 3):
  - Delegado exclusivamente por `MAIN ADMIN` via e-mail corporativo.
  - **Regra de Pré-Delegação / Reativação:** Ao ser delegado por `MAIN ADMIN` (mesmo antes do 1º login ou se `active=false`), o e-mail já é gravado como `space_admin` naquele espaço e o cadastro é garantido como `active=true`.
  - Tem todas as permissões de `editor` no seu espaço + gerencia membros `editor` e `user` (`GET/POST/PATCH/DELETE /api/spaces/{spaceKey}/members`).
  - **Proibido (`HTTP 403`)** de: ver outros espaços não concedidos, criar espaços, delegar/remover outro `space_admin` ou tocar nos `MAIN ADMINs`.
- `editor` (**Editor do Espaço** — rank 2):
  - Tem todas as permissões de `user` + **Personalização No-Code do Espaço**:
    - Criar, renomear, reordenar e **apagar** colunas de Status (`POST/PATCH/DELETE /api/spaces/{spaceKey}/statuses...`), inclusive os padrões (desde que reste ao menos 1 status; tickets na coluna apagada migram automaticamente para o 1º status restante do espaço).
    - Criar, editar, reordenar e **apagar** Prioridades (`POST/PATCH/DELETE /api/spaces/{spaceKey}/priorities...`), inclusive as padrões (desde que reste ao menos 1 prioridade; tickets com a prioridade apagada migram para a 1ª prioridade restante).
    - Criar, reordenar e **apagar** Campos/Colunas Customizadas (`POST/PATCH/DELETE /api/spaces/{spaceKey}/custom-fields...`).
    - Arquivar cards (`DELETE /api/items/{itemId}`) e salvar layout do Resumo.
- `user` (**User do Espaço** — rank 1):
  - Visualiza o espaço autorizado (`schema`, `items`, `overview`, `worklogs`, `copilot`).
  - **Cria cards** (`POST /api/spaces/{spaceKey}/items` — `start_date` por padrão é sempre o dia de criação `YYYY-MM-DD`).
  - **Edita cards** (`PATCH /api/items/{itemId}` — datas/prazos, status, follow-up, descrição, responsável, criticidade/prioridade, campos customizados, horas diretas).
  - **Comenta / Follow-up** (`POST /api/items/{itemId}/comments`).
  - **PermaTrack**: gera sugestões IA e salva/confirma suas próprias horas.
  - **Proibido (`HTTP 403`)** de personalizar colunas/status/prioridades do espaço e de gerenciar permissões.

---

## 2. Padrões Nativos de Todo Espaço (Editáveis e Apagáveis por `editor`+)

### 2.1 Esteira de 7 Status Padrão (`space_statuses`)
1. `BACKLOG` — **Backlog** — `#FFFFFF` (Branco/Transparente) — `sla_behavior: "none"`, `requires_note: false`, `position: 100`
2. `ANALISE` — **Análise** — `#3B82F6` (Azul) — `sla_behavior: "active"`, `requires_note: false`, `position: 200`
3. `DESENVOLVIMENTO` — **Desenvolvimento** — `#EAB308` (Amarelo) — `sla_behavior: "active"`, `requires_note: false`, `position: 300`
4. `TESTE` — **Teste** — `#EA580C` (Laranja) — `sla_behavior: "review"`, `requires_note: false`, `position: 400`
5. `HOMOLOGACAO` — **Homologação** — `#EA580C` (Laranja) — `sla_behavior: "review"`, `requires_note: false`, `position: 500`
6. `DONE` — **Concluído** — `#22A06B` (Verde) — `sla_behavior: "completed"`, `requires_note: false`, `position: 600`
7. `BLOCKED` — **Block/Standby** — `#DC4C4C` (Vermelho) — `sla_behavior: "paused"`, `requires_note: true`, `position: 700`

### 2.2 Esteira de 3 Prioridades Padrão (`space_priorities`)
1. `low` — **Baixa** — `#64748B` — `position: 100`
2. `medium` — **Média** — `#3B82F6` — `position: 200`
3. `high` — **Alta** — `#EA580C` — `position: 300`

### 2.3 Regra `start_date` Padrão
Todo card criado sem `start_date` explícito recebe obrigatoriamente a **data do dia da criação (`YYYY-MM-DD` em BRT)**.

---

## 3. Endpoints Novos e Atualizados (JSON Shapes)

### 3.1 Autenticação Google Corporativa & Sessão
- `POST /api/auth/google`
  - Request: `{ "credential"?: string, "email"?: string, "name"?: string }`
    - Se `credential` (ID Token Google) for enviado: valida via endpoint OIDC Google (`tokeninfo`), exige `email_verified` e domínio `@grupopermaneo.com.br` (ou e-mail já pré-delegado em `space_memberships`).
    - Se `AUTH_MODE != "production"` e `email` for enviado (fluxo corporativo simulado em dev/homologação): autentica/cria o usuário corporativo ativo imediatamente, vinculando quaisquer `space_memberships` pré-delegados para aquele e-mail!
  - Response: `{ "ok": true, "token": "pms_...", "user": User }` + cookie `permaplan_session`.
- `GET /api/me`
  - Response: `{ "user": User, "users_directory": User[], "google_client_id": string, "auth_mode": string }`
  - Onde `User` inclui `"is_main_admin": boolean`.

### 3.2 Espaços & Membros (`space_memberships`)
- `GET /api/spaces`
  - Para `main_admin`: retorna todos os espaços com `"my_role": "main_admin"` e `"co_owners": string[]`.
  - Para demais usuários: retorna **somente** os espaços onde `LOWER(user.email)` possui registro em `space_memberships`, com `"my_role": "space_admin" | "editor" | "user"` e `"co_owners": string[]`. (Retorna `[]` se novo usuário ainda não tiver espaço delegado).
- `POST /api/spaces` *(exclusivo `main_admin`)*
  - Request: `{ "key": "COM", "name": "Comercial", "description": "...", "owner_email"?: "larissa@grupopermaneo.com.br", "owner_name"?: "Larissa" }`
  - Cria o espaço já populado com os **7 Status Padrão** e as **3 Prioridades Padrão**, e se `owner_email` for informado, já grava `owner_email` como `space_admin` (Co-Owner ativo) daquele espaço!
  - Response `201`: `{ "space": Space }`
- `DELETE /api/spaces/{spaceKey}` *(exclusivo `main_admin`)*
- `GET /api/spaces/{spaceKey}/members` *(requer acesso ao espaço; gestão requer `space_admin` ou `main_admin`)*
  - Response: `{ "space_key": string, "my_role": string, "main_admins": User[], "members": SpaceMember[] }`
  - `SpaceMember`: `{ "id": string, "space_key": string, "user_email": string, "user_id"?: string, "name": string, "initials": string, "active": boolean, "space_role": "space_admin" | "editor" | "user", "granted_by": string, "created_at": string }`
- `POST /api/spaces/{spaceKey}/members` *(requer `space_admin` ou `main_admin`)*
  - Request: `{ "email": string, "name"?: string, "area"?: string, "space_role": "space_admin" | "editor" | "user" }`
  - Regras:
    - Somente `main_admin` pode atribuir `space_role = "space_admin"`. Se `space_admin` tentar atribuir `"space_admin"`, retorna `HTTP 403`.
    - Se `email` for um `main_admin`, retorna `HTTP 403` (Main Admins já possuem acesso global imutável).
    - Pré-cria ou reativa (`active = true`) o usuário correspondente em `users` e faz upsert em `space_memberships`.
- `PATCH /api/spaces/{spaceKey}/members/{memberId}` *(requer `space_admin` ou `main_admin`)*
  - Request: `{ "space_role": "space_admin" | "editor" | "user" }` (mesmas travas `403` acima).
- `DELETE /api/spaces/{spaceKey}/members/{memberId}` *(requer `space_admin` ou `main_admin`)*
  - Bloqueia `403` se alvo for `main_admin`, ou se ator for `space_admin` tentando remover um `space_admin`.

### 3.3 Schema do Espaço (`Statuses`, `Priorities`, `CustomFields`)
- `GET /api/spaces/{spaceKey}/schema`
  - Response: `{ "space": Space, "my_role": "main_admin" | "space_admin" | "editor" | "user", "statuses": StatusDef[], "priorities": PriorityDef[], "custom_fields": CustomFieldDef[] }`
  - `PriorityDef`: `{ "id": string, "space_key"?: string, "key": string, "label": string, "color": string, "position": number }`
- Statuses (`requer editor+` no espaço):
  - `POST /api/spaces/{spaceKey}/statuses`
  - `PATCH /api/spaces/{spaceKey}/statuses/reorder`
  - `PATCH /api/spaces/{spaceKey}/statuses/{statusId}`
  - `DELETE /api/spaces/{spaceKey}/statuses/{statusId}` *(migra cards existentes para o 1º status restante)*
- Priorities (`requer editor+` no espaço):
  - `POST /api/spaces/{spaceKey}/priorities`
  - `PATCH /api/spaces/{spaceKey}/priorities/reorder`
  - `PATCH /api/spaces/{spaceKey}/priorities/{priorityId}`
  - `DELETE /api/spaces/{spaceKey}/priorities/{priorityId}` *(migra cards existentes para a 1ª prioridade restante)*
- Custom Fields (`requer editor+` no espaço):
  - `POST /api/spaces/{spaceKey}/custom-fields`
  - `PATCH /api/spaces/{spaceKey}/custom-fields/reorder`
  - `DELETE /api/spaces/{spaceKey}/custom-fields/{fieldId}`
