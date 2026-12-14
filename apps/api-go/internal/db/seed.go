package db

import (
	"context"
	"encoding/json"
	"os"
	"time"

	"github.com/permaneo/permaplan-api/internal/models"
	"github.com/permaneo/permaplan-api/internal/sla"
)

func (s *Store) SeedIfEmpty(ctx context.Context) error {
	var userCount int
	if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM users`).Scan(&userCount); err != nil {
		return err
	}
	if userCount > 0 {
		return nil
	}

	now := time.Now().UTC()
	nowStr := formatTimeUTC(now)
	brtNow := now.In(sla.BRTLocation())
	todayStr := brtNow.Format("2006-01-02")

	// Zero hardcoded secrets (POL-SEGREDOS): optional bootstrap password strictly from env
	bootstrapHash := HashPassword(os.Getenv("AUTH_BOOTSTRAP_PASSWORD"))

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	// 1. Seed Real Corporate Users (@grupopermaneo.com.br verified in permai-agentes IAM & terraform_project/envs/prod/locals.tf)
	// Strictly only Vinicius Pinheiro (usr_vp) and Guilherme Pandur (usr_gp) are Global Main Admins (role = 'admin').
	// Claudio Brum (usr_cb) is global 'manager' and Space Admin (Co-Owner) of PDTI.
	// Accounts outside PDTI start with 0 space_memberships (Zero-Trust isolation until Main Admin / Co-Owner delegates).
	type seedUser struct {
		id, name, email, initials, area, role string
	}
	users := []seedUser{
		{"usr_vp", "Vinicius Pinheiro", "vinicius.pinheiro@grupopermaneo.com.br", "VP", "Dados & IA", "admin"},
		{"usr_gp", "Guilherme Pandur", "guilherme.pandur@grupopermaneo.com.br", "GP", "Governança Dados", "admin"},
		{"usr_cb", "Claudio Brum", "claudio.brum@grupopermaneo.com.br", "CB", "Dados & IA", "manager"},
		{"usr_vn", "Vinicius Nascimento", "vinicius.nascimento@grupopermaneo.com.br", "VN", "Dados & IA", "edit"},
		{"usr_la", "Lucas Abraão", "lucas.abraao@grupopermaneo.com.br", "LA", "Dados & IA", "edit"},
		{"usr_ls", "Lucas Pedroso da Silva", "lucas.silva@grupopermaneo.com.br", "LS", "Dados & IA", "edit"},
		{"usr_ip", "Isabela Portella", "isabela.portella@grupopermaneo.com.br", "IP", "Dados & IA", "edit"},
		{"usr_yr", "Yuri Nogueira", "yuri.nogueira@grupopermaneo.com.br", "YN", "Dados & IA", "edit"},
		{"usr_vw", "Victoria Vasconcelos", "victoria.vasconcelos@grupopermaneo.com.br", "VV", "Comercial", "viewer"},
		{"usr_land", "Larissa Andrade", "larissa.andrade@grupopermaneo.com.br", "LA", "Comercial", "viewer"},
		{"usr_lm", "Larissa Moura", "larissa.moura@grupopermaneo.com.br", "LM", "Compras", "viewer"},
		{"usr_vm", "Vinicius Mocelin", "vinicius.mocelin@grupopermaneo.com.br", "VM", "Compras", "viewer"},
		{"usr_fs", "Felipe Sousa", "felipe.sousa@grupopermaneo.com.br", "FS", "GPP", "viewer"},
		{"usr_fb", "Fernando Braga", "fernando.braga@grupopermaneo.com.br", "FB", "GPP", "viewer"},
		{"usr_ms", "Myllena Silva", "myllena.silva@grupopermaneo.com.br", "MS", "CRM", "viewer"},
		{"usr_cm", "Caroline Macedo", "caroline.macedo@grupopermaneo.com.br", "CM", "CRM", "viewer"},
		{"usr_ra", "Raquel Albergaria", "raquel.albergaria@grupopermaneo.com.br", "RA", "CRM", "viewer"},
	}

	insUser := s.rebind(`INSERT INTO users (id, name, email, initials, area, role, active, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
	for _, u := range users {
		if _, err := tx.ExecContext(ctx, insUser, u.id, u.name, models.NormalizeEmail(u.email), u.initials, u.area, u.role, true, bootstrapHash, nowStr, nowStr); err != nil {
			return err
		}
	}

	// Seed RBAC Audit Log entries
	insAudit := s.rebind(`INSERT INTO rbac_audit_log (id, actor_id, actor_name, target_user_id, target_user_name, action, old_value, new_value, details, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
	auditSeeds := []struct {
		id, actorID, actorName, targetID, targetName, action, oldV, newV, details string
		offsetHours                                                               int
	}{
		{"aud_01", "usr_vp", "Vinicius Pinheiro", "usr_gp", "Guilherme Pandur", "role_changed", "manager", "admin", "Main Admin Global imutável configurado (Vinicius Pinheiro + Guilherme Pandur)", -96},
		{"aud_02", "usr_vp", "Vinicius Pinheiro", "usr_cb", "Claudio Brum", "space_role_granted", "", "space_admin", "Delegado como Co-Owner (space_admin) do espaço PDTI", -72},
		{"aud_03", "usr_cb", "Claudio Brum", "usr_la", "Lucas Abraão", "space_role_granted", "user", "editor", "Habilitado como Editor No-Code no espaço PDTI", -24},
	}
	for _, a := range auditSeeds {
		ts := formatTimeUTC(now.Add(time.Duration(a.offsetHours) * time.Hour))
		if _, err := tx.ExecContext(ctx, insAudit, a.id, a.actorID, a.actorName, a.targetID, a.targetName, a.action, a.oldV, a.newV, a.details, ts); err != nil {
			return err
		}
	}

	// 2. Seed the 3 Official Initial Spaces (PDTI, PLI, PTI; COM & FIN can be created on demand by Main Admins)
	defaultWidgets := `["kpis_7d","donuts_row","sla_health","hours_allocation"]`
	insSpace := s.rebind(`INSERT INTO spaces (id, key, name, description, next_seq, widget_order, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
	spaces := []struct {
		id, key, name, desc string
		nextSeq             int64
	}{
		{"sp_pdti", "PDTI", "Permadata - Plataforma de Dados V.2", "Lakehouse Medallion, Governança dbt, Linhagem Semântica e Agentes IAOps", 479},
		{"sp_pli", "PLI", "Permaneo Lab & Inovação Comercial", "Produtos Digitais B2B, Simulador Comercial, Integrações CRM/ERP e Automação", 1567},
		{"sp_pti", "PTI", "Permatech - Infraestrutura & Segurança", "Sustentação Cloud, Redes Zero-Trust, Observabilidade SRE e Governança de Segredos", 306},
	}
	for _, sp := range spaces {
		if _, err := tx.ExecContext(ctx, insSpace, sp.id, sp.key, sp.name, sp.desc, sp.nextSeq, defaultWidgets, nowStr); err != nil {
			return err
		}
	}

	// 2b. Seed Initial Per-Space Memberships on PDTI
	// Note: usr_vw (victoria.vasconcelos@grupopermaneo.com.br) and non-PDTI accounts intentionally have ZERO space_memberships to verify 403 isolation.
	insMember := s.rebind(`INSERT INTO space_memberships (id, space_key, user_email, space_role, granted_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
	pdtiMembers := []struct {
		id, email, role string
	}{
		{"sm_pdti_cb", "claudio.brum@grupopermaneo.com.br", "space_admin"},
		{"sm_pdti_la", "lucas.abraao@grupopermaneo.com.br", "editor"},
		{"sm_pdti_ls", "lucas.silva@grupopermaneo.com.br", "user"},
		{"sm_pdti_vn", "vinicius.nascimento@grupopermaneo.com.br", "user"},
		{"sm_pdti_ip", "isabela.portella@grupopermaneo.com.br", "user"},
		{"sm_pdti_yr", "yuri.nogueira@grupopermaneo.com.br", "user"},
	}
	for _, m := range pdtiMembers {
		if _, err := tx.ExecContext(ctx, insMember, m.id, "PDTI", models.NormalizeEmail(m.email), m.role, "vinicius.pinheiro@grupopermaneo.com.br", nowStr, nowStr); err != nil {
			return err
		}
	}

	// 3. Seed the 7 Default Kanban Statuses + 3 Default Priorities + 3 Custom Fields per Space
	insStatus := s.rebind(`INSERT INTO space_statuses (id, space_key, key, label, color, position, sla_behavior, requires_note, wip_limit) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
	defaultStatuses := models.DefaultSpaceStatuses()
	for _, sp := range spaces {
		for _, st := range defaultStatuses {
			stID := "st_" + slugifyKey(st.Key, false) + "_" + slugifyKey(sp.key, false)
			if _, err := tx.ExecContext(ctx, insStatus, stID, sp.key, st.Key, st.Label, st.Color, st.Position, st.SLABehavior, st.RequiresNote, st.WIPLimit); err != nil {
				return err
			}
		}
	}

	insPriority := s.rebind(`INSERT INTO space_priorities (id, space_key, key, label, color, position) VALUES (?, ?, ?, ?, ?, ?)`)
	defaultPriorities := models.DefaultSpacePriorities()
	for _, sp := range spaces {
		for _, pr := range defaultPriorities {
			prID := "pr_" + slugifyKey(pr.Key, false) + "_" + slugifyKey(sp.key, false)
			if _, err := tx.ExecContext(ctx, insPriority, prID, sp.key, pr.Key, pr.Label, pr.Color, pr.Position); err != nil {
				return err
			}
		}
	}

	insCF := s.rebind(`INSERT INTO custom_field_defs (id, space_key, field_key, label, field_type, required, options, position, show_in_grid, show_in_ticket) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
	cfTemplate := []struct {
		baseID, key, label, ftype, opts string
		pos                             int
		inGrid, inTicket                bool
	}{
		{"cf_comp", "componente", "Componente", "text", `[]`, 100, true, true},
		{"cf_demanda", "tipo_demanda", "Tipo de Demanda", "enum", `["Evolução","Governança","IAOps","Sustentação","Migração"]`, 200, true, true},
		{"cf_sp", "story_points", "Complexidade (SP)", "number", `[]`, 300, false, true},
	}
	for _, sp := range spaces {
		for _, cf := range cfTemplate {
			cfID := cf.baseID
			if sp.key != "PDTI" {
				cfID = cf.baseID + "_" + sp.key
			}
			if _, err := tx.ExecContext(ctx, insCF, cfID, sp.key, cf.key, cf.label, cf.ftype, false, cf.opts, cf.pos, cf.inGrid, cf.inTicket); err != nil {
				return err
			}
		}
	}

	// 4. Seed 32 Realistic Work Items in 3-Level Hierarchy across the 7 Default Statuses & 3 Default Priorities
	d := func(daysOffset int) string {
		return brtNow.AddDate(0, 0, daysOffset).Format("2006-01-02")
	}
	strPtr := func(v string) *string { return &v }

	type seedItem struct {
		id, spaceKey, code string
		parentID           *string
		level              int
		itemType, title    string
		desc               string
		area, assigneeID   string
		status, priority   string
		rank               float64
		startDate, dueDate string
		estH, directH      float64
		slaTargetH         float64
		activeMins         int
		blockedMins        int
		blockedReason      string
		custom             map[string]any
		deps               []string
		createdOffsetDays  int
		updatedOffsetHours int
	}

	items := []seedItem{
		// ==================== SPACE: PDTI (21 items, 3 levels, all 7 statuses) ====================
		{
			id: "wi_42", spaceKey: "PDTI", code: "PDTI-42", parentID: nil, level: 0,
			itemType: "Epic", title: "E1 - Arquitetura Medallion Lakehouse V.2",
			desc: "## Objetivo\nConsolidar ingestão incremental Bronze/Silver/Gold com contratos auditáveis e latência sub-15min.",
			area: "Dados & IA", assigneeID: "usr_vp", status: "DONE", priority: "high", rank: 100,
			startDate: d(-35), dueDate: d(-5), estH: 24.0, directH: 0.0, slaTargetH: 40.0,
			activeMins: 1180, blockedMins: 0,
			custom: map[string]any{"componente": "lakehouse-core", "tipo_demanda": "Migração", "story_points": 13},
			deps:   []string{}, createdOffsetDays: -35, updatedOffsetHours: -48,
		},
		{
			id: "wi_43", spaceKey: "PDTI", code: "PDTI-43", parentID: strPtr("wi_42"), level: 1,
			itemType: "Task", title: "Ingestão CDC Postgres -> Bronze Apache Iceberg",
			desc: "Pipeline idempotente com particionamento diário e schema evolution seguro.",
			area: "Dados & IA", assigneeID: "usr_la", status: "DONE", priority: "high", rank: 110,
			startDate: d(-34), dueDate: d(-14), estH: 12.0, directH: 12.0, slaTargetH: 20.0,
			activeMins: 720, blockedMins: 0,
			custom: map[string]any{"componente": "cdc-iceberg", "tipo_demanda": "Migração", "story_points": 8},
			deps:   []string{}, createdOffsetDays: -34, updatedOffsetHours: -72,
		},
		{
			id: "wi_44", spaceKey: "PDTI", code: "PDTI-44", parentID: strPtr("wi_42"), level: 1,
			itemType: "Task", title: "Modelagem Camada Silver Padronizada dbt-core",
			desc: "Padronização de chaves surrogate, tipagem UTC e testes de unicidade automatizados.",
			area: "Governança Dados", assigneeID: "usr_gp", status: "DONE", priority: "medium", rank: 120,
			startDate: d(-20), dueDate: d(-5), estH: 12.0, directH: 10.5, slaTargetH: 18.0,
			activeMins: 630, blockedMins: 0,
			custom: map[string]any{"componente": "dbt-silver", "tipo_demanda": "Governança", "story_points": 5},
			deps:   []string{"wi_43"}, createdOffsetDays: -20, updatedOffsetHours: -48,
		},

		// Epic PDTI-147 -> Task PDTI-149 -> Sub-tasks PDTI-150, PDTI-151
		{
			id: "wi_147", spaceKey: "PDTI", code: "PDTI-147", parentID: nil, level: 0,
			itemType: "Epic", title: "E4 - Catálogo Semântico & Linhagem Governança",
			desc: "## Objetivo\nMapear 100% da linhagem colunar das tabelas Gold críticas e contratos de SLA de dados.",
			area: "Governança Dados", assigneeID: "usr_gp", status: "DESENVOLVIMENTO", priority: "high", rank: 200,
			startDate: d(-18), dueDate: d(6), estH: 20.0, directH: 0.0, slaTargetH: 32.0,
			activeMins: 940, blockedMins: 60,
			custom: map[string]any{"componente": "data-catalog", "tipo_demanda": "Governança", "story_points": 13},
			deps:   []string{"wi_42"}, createdOffsetDays: -18, updatedOffsetHours: -6,
		},
		{
			id: "wi_148", spaceKey: "PDTI", code: "PDTI-148", parentID: strPtr("wi_147"), level: 1,
			itemType: "Story", title: "Contratos de Dados YAML + Testes de Qualidade N0",
			desc: "Validação determinística de freshness, volume e chaves primárias em todas as marts.",
			area: "Governança Dados", assigneeID: "usr_gp", status: "DONE", priority: "high", rank: 210,
			startDate: d(-16), dueDate: d(-3), estH: 8.0, directH: 8.0, slaTargetH: 16.0,
			activeMins: 480, blockedMins: 0,
			custom: map[string]any{"componente": "dbt-contracts", "tipo_demanda": "Governança", "story_points": 5},
			deps:   []string{}, createdOffsetDays: -16, updatedOffsetHours: -36,
		},
		{
			id: "wi_149", spaceKey: "PDTI", code: "PDTI-149", parentID: strPtr("wi_147"), level: 1,
			itemType: "Task", title: "Grafo de Linhagem Colunar API -> Camada Gold",
			desc: "Extração automática de dependências SQL para rastreabilidade fim-a-fim.",
			area: "Dados & IA", assigneeID: "usr_la", status: "DESENVOLVIMENTO", priority: "medium", rank: 220,
			startDate: d(-10), dueDate: d(5), estH: 12.0, directH: 0.0, slaTargetH: 20.0,
			activeMins: 600, blockedMins: 0,
			custom: map[string]any{"componente": "lineage-graph", "tipo_demanda": "Governança", "story_points": 8},
			deps:   []string{"wi_148"}, createdOffsetDays: -10, updatedOffsetHours: -4,
		},
		{
			id: "wi_150", spaceKey: "PDTI", code: "PDTI-150", parentID: strPtr("wi_149"), level: 2,
			itemType: "Sub-task", title: "Extrator de manifesto dbt v1.9 e catálogo Postgres",
			desc: "Coleta de nós e colunas expostas em views analíticas.",
			area: "Dados & IA", assigneeID: "usr_la", status: "DONE", priority: "medium", rank: 221,
			startDate: d(-9), dueDate: d(-2), estH: 6.0, directH: 5.5, slaTargetH: 12.0,
			activeMins: 330, blockedMins: 0,
			custom: map[string]any{"componente": "lineage-graph", "tipo_demanda": "Governança", "story_points": 3},
			deps:   []string{}, createdOffsetDays: -9, updatedOffsetHours: -30,
		},
		{
			id: "wi_151", spaceKey: "PDTI", code: "PDTI-151", parentID: strPtr("wi_149"), level: 2,
			itemType: "Sub-task", title: "Publicação de arestas colunares no endpoint de auditoria",
			desc: "Serialização JSON indexada por métrica de negócio.",
			area: "Dados & IA", assigneeID: "usr_la", status: "DESENVOLVIMENTO", priority: "medium", rank: 222,
			startDate: d(-3), dueDate: d(4), estH: 6.0, directH: 4.5, slaTargetH: 12.0,
			activeMins: 270, blockedMins: 0,
			custom: map[string]any{"componente": "lineage-api", "tipo_demanda": "Evolução", "story_points": 5},
			deps:   []string{"wi_150"}, createdOffsetDays: -3, updatedOffsetHours: -3,
		},

		// Epic PDTI-186 (BLOCKED / SLA Risk & Breached items)
		{
			id: "wi_186", spaceKey: "PDTI", code: "PDTI-186", parentID: nil, level: 0,
			itemType: "Epic", title: "E5 - Conectores ERP & Conciliação Financeira",
			desc: "## Contexto\nSincronização incremental das notas fiscais e centros de custo com conciliação contábil D+0.",
			area: "Sistemas", assigneeID: "usr_ip", status: "BLOCKED", priority: "high", rank: 300,
			startDate: d(-15), dueDate: d(2), estH: 18.0, directH: 0.0, slaTargetH: 24.0,
			activeMins: 810, blockedMins: 420,
			blockedReason: "Aguardando liberação de rota VPN IPSec no ambiente de homologação ERP externo",
			custom:        map[string]any{"componente": "erp-connector", "tipo_demanda": "Sustentação", "story_points": 8},
			deps:          []string{"wi_42"}, createdOffsetDays: -15, updatedOffsetHours: -5,
		},
		{
			id: "wi_187", spaceKey: "PDTI", code: "PDTI-187", parentID: strPtr("wi_186"), level: 1,
			itemType: "Bug", title: "Timeout na paginação de notas fiscais lote noturno",
			desc: "Endpoint SOAP/REST do fornecedor corta conexão após 5.000 registros sem cursor.",
			area: "Sistemas", assigneeID: "usr_ip", status: "BLOCKED", priority: "high", rank: 310,
			startDate: d(-12), dueDate: d(-1), estH: 8.0, directH: 6.0, slaTargetH: 8.0,
			activeMins: 540, blockedMins: 360, // breached (> 8.0h target & past due)
			blockedReason: "Fornecedor ERP escalou ticket interno #88412 para aplicar índice na view fiscal",
			custom:        map[string]any{"componente": "erp-connector", "tipo_demanda": "Sustentação", "story_points": 5},
			deps:          []string{}, createdOffsetDays: -12, updatedOffsetHours: -5,
		},
		{
			id: "wi_188", spaceKey: "PDTI", code: "PDTI-188", parentID: strPtr("wi_186"), level: 1,
			itemType: "Task", title: "Reconciliação incremental de centros de custo Gold",
			desc: "Batimento diário entre razão contábil e DRE analítico Permadata.",
			area: "Sistemas", assigneeID: "usr_ip", status: "HOMOLOGACAO", priority: "high", rank: 320,
			startDate: d(-8), dueDate: d(3), estH: 10.0, directH: 7.5, slaTargetH: 10.0,
			activeMins: 490, blockedMins: 60, // at_risk (>= 75% of 600 mins)
			custom:     map[string]any{"componente": "dbt-finance", "tipo_demanda": "Governança", "story_points": 5},
			deps:       []string{}, createdOffsetDays: -8, updatedOffsetHours: -10,
		},

		// Epic PDTI-246 -> PDTI-234 -> PDTI-241, PDTI-242, PDTI-243 + PDTI-235, PDTI-236 (Flagship 3-Level Tree!)
		{
			id: "wi_246", spaceKey: "PDTI", code: "PDTI-246", parentID: nil, level: 0,
			itemType: "Epic", title: "E7 - Evolução com IA (Revisão de PR)",
			desc: "## Objetivo\nAutomatizar detecção semântica de quebras de métricas dbt/SQL em Pull Requests com guarda determinística N0.",
			area: "Dados & IA", assigneeID: "usr_vn", status: "DESENVOLVIMENTO", priority: "high", rank: 400,
			startDate: d(-7), dueDate: d(14), estH: 28.0, directH: 0.0, slaTargetH: 40.0,
			activeMins: 520, blockedMins: 120,
			custom: map[string]any{"componente": "dbt-gold", "tipo_demanda": "IAOps", "story_points": 13},
			deps:   []string{"wi_147"}, createdOffsetDays: -7, updatedOffsetHours: -2,
		},
		{
			id: "wi_234", spaceKey: "PDTI", code: "PDTI-234", parentID: strPtr("wi_246"), level: 1,
			itemType: "Task", title: "Motor Semântico de Revisão de PR dbt + SQL",
			desc: "Pipeline híbrido AST N0 + LLM N2 para auditar impactos em marts críticas antes do merge.",
			area: "Dados & IA", assigneeID: "usr_vn", status: "DESENVOLVIMENTO", priority: "high", rank: 410,
			startDate: d(-6), dueDate: d(7), estH: 16.0, directH: 0.0, slaTargetH: 24.0,
			activeMins: 870, blockedMins: 60,
			custom: map[string]any{"componente": "pr-reviewer-ia", "tipo_demanda": "IAOps", "story_points": 8},
			deps:   []string{"wi_149"}, createdOffsetDays: -6, updatedOffsetHours: -2,
		},
		{
			id: "wi_241", spaceKey: "PDTI", code: "PDTI-241", parentID: strPtr("wi_234"), level: 2,
			itemType: "Sub-task", title: "Parser AST de métricas SQL/dbt no diff de PR",
			desc: "Extração determinística de joins, filtros WHERE e agregações alteradas no diff.",
			area: "Dados & IA", assigneeID: "usr_vn", status: "DONE", priority: "high", rank: 411,
			startDate: d(-6), dueDate: d(-1), estH: 6.0, directH: 6.5, slaTargetH: 12.0,
			activeMins: 390, blockedMins: 0,
			custom: map[string]any{"componente": "sql-ast", "tipo_demanda": "IAOps", "story_points": 3},
			deps:   []string{}, createdOffsetDays: -6, updatedOffsetHours: -20,
		},
		{
			id: "wi_242", spaceKey: "PDTI", code: "PDTI-242", parentID: strPtr("wi_234"), level: 2,
			itemType: "Sub-task", title: "Validador N0 Faithfulness contra catálogo Gold",
			desc: "Impede alucinação de nomes de tabelas/colunas nas recomendações geradas no PR.",
			area: "Dados & IA", assigneeID: "usr_vn", status: "DESENVOLVIMENTO", priority: "high", rank: 412,
			startDate: d(-2), dueDate: d(4), estH: 5.0, directH: 4.0, slaTargetH: 10.0,
			activeMins: 240, blockedMins: 60,
			custom: map[string]any{"componente": "faithfulness-guard", "tipo_demanda": "IAOps", "story_points": 3},
			deps:   []string{"wi_241"}, createdOffsetDays: -2, updatedOffsetHours: -2,
		},
		{
			id: "wi_243", spaceKey: "PDTI", code: "PDTI-243", parentID: strPtr("wi_234"), level: 2,
			itemType: "Sub-task", title: "Webhook GitHub Actions publicando score de impacto",
			desc: "Comentário estruturado no PR com checklist de aprovação de governança.",
			area: "Dados & IA", assigneeID: "usr_cb", status: "TESTE", priority: "medium", rank: 413,
			startDate: d(-2), dueDate: d(5), estH: 5.0, directH: 4.0, slaTargetH: 10.0,
			activeMins: 240, blockedMins: 0,
			custom: map[string]any{"componente": "gh-webhook", "tipo_demanda": "IAOps", "story_points": 2},
			deps:   []string{"wi_241"}, createdOffsetDays: -2, updatedOffsetHours: -6,
		},
		{
			id: "wi_235", spaceKey: "PDTI", code: "PDTI-235", parentID: strPtr("wi_246"), level: 1,
			itemType: "Story", title: "Painel de Telemetria IAOps (Custo, Latência e Drift)",
			desc: "Integração iaops_comum para rastrear consumo por execução e taxa de fallback N0.",
			area: "Dados & IA", assigneeID: "usr_cb", status: "DESENVOLVIMENTO", priority: "medium", rank: 420,
			startDate: d(-3), dueDate: d(9), estH: 8.0, directH: 5.5, slaTargetH: 16.0,
			activeMins: 330, blockedMins: 0,
			custom: map[string]any{"componente": "iaops-telemetry", "tipo_demanda": "IAOps", "story_points": 5},
			deps:   []string{}, createdOffsetDays: -3, updatedOffsetHours: -4,
		},
		{
			id: "wi_236", spaceKey: "PDTI", code: "PDTI-236", parentID: strPtr("wi_246"), level: 1,
			itemType: "Task", title: "Suíte de Evals Adversariais Anti-Prompt-Injection",
			desc: "Bateria automatizada com 50 diffs sintéticos maliciosos ou ambíguos.",
			area: "Dados & IA", assigneeID: "usr_vn", status: "ANALISE", priority: "medium", rank: 430,
			startDate: d(1), dueDate: d(13), estH: 4.0, directH: 3.0, slaTargetH: 12.0,
			activeMins: 180, blockedMins: 0,
			custom: map[string]any{"componente": "iaops-evals", "tipo_demanda": "IAOps", "story_points": 3},
			deps:   []string{"wi_234"}, createdOffsetDays: -1, updatedOffsetHours: -12,
		},

		// Epic PDTI-283 -> PDTI-478, PDTI-260
		{
			id: "wi_283", spaceKey: "PDTI", code: "PDTI-283", parentID: nil, level: 0,
			itemType: "Epic", title: "E9 - Core PermaPlan + PermaTrack Unificado",
			desc: "## Objetivo\nUnificar planejamento hierárquico, SLA útil N0 e extração automática de horas auditadas.",
			area: "Dados & IA", assigneeID: "usr_vp", status: "DESENVOLVIMENTO", priority: "high", rank: 500,
			startDate: d(-5), dueDate: d(10), estH: 20.0, directH: 0.0, slaTargetH: 36.0,
			activeMins: 540, blockedMins: 0,
			custom: map[string]any{"componente": "permaplan-core", "tipo_demanda": "Evolução", "story_points": 13},
			deps:   []string{}, createdOffsetDays: -5, updatedOffsetHours: -1,
		},
		{
			id: "wi_478", spaceKey: "PDTI", code: "PDTI-478", parentID: strPtr("wi_283"), level: 1,
			itemType: "Task", title: "Motor N0 de SLA Útil (09h-18h BRT) e Hub SSE Concorrente",
			desc: "Cálculo exato seg-sex 09h-18h BRT pausando em BLOCKED e roll-up recursivo de horas.",
			area: "Dados & IA", assigneeID: "usr_vp", status: "DESENVOLVIMENTO", priority: "high", rank: 510,
			startDate: d(-4), dueDate: d(3), estH: 12.0, directH: 7.0, slaTargetH: 16.0,
			activeMins: 420, blockedMins: 0,
			custom: map[string]any{"componente": "api-go-sla", "tipo_demanda": "Evolução", "story_points": 8},
			deps:   []string{}, createdOffsetDays: -4, updatedOffsetHours: -1,
		},
		{
			id: "wi_260", spaceKey: "PDTI", code: "PDTI-260", parentID: strPtr("wi_283"), level: 1,
			itemType: "Story", title: "Exportador Executivo de Timesheet Auditado Mensal",
			desc: "Consolidação de horas aprovadas por centro de custo e diretoria.",
			area: "Comercial", assigneeID: "usr_yr", status: "BACKLOG", priority: "low", rank: 520,
			startDate: d(4), dueDate: d(18), estH: 8.0, directH: 2.0, slaTargetH: 20.0,
			activeMins: 120, blockedMins: 0,
			custom: map[string]any{"componente": "permatrack-export", "tipo_demanda": "Evolução", "story_points": 3},
			deps:   []string{"wi_478"}, createdOffsetDays: -2, updatedOffsetHours: -18,
		},

		// ==================== SPACE: PLI (6 items, 3 levels) ====================
		{
			id: "wi_pli_1563", spaceKey: "PLI", code: "PLI-1563", parentID: nil, level: 0,
			itemType: "Epic", title: "Portal Comercial B2B & Simulador de Propostas V.3",
			desc: "Novo motor de precificação dinâmica com alçadas automáticas de margem.",
			area: "Comercial", assigneeID: "usr_ip", status: "DESENVOLVIMENTO", priority: "high", rank: 100,
			startDate: d(-14), dueDate: d(8), estH: 24.0, directH: 0.0, slaTargetH: 36.0,
			activeMins: 570, blockedMins: 0,
			custom: map[string]any{"componente": "portal-b2b", "tipo_demanda": "Evolução", "story_points": 13},
			deps:   []string{}, createdOffsetDays: -14, updatedOffsetHours: -3,
		},
		{
			id: "wi_pli_1564", spaceKey: "PLI", code: "PLI-1564", parentID: strPtr("wi_pli_1563"), level: 1,
			itemType: "Task", title: "Motor de Alçadas e Cálculo de Margem Líquida",
			desc: "Regras determinísticas de desconto por regional e histórico de inadimplência.",
			area: "Sistemas", assigneeID: "usr_ip", status: "DESENVOLVIMENTO", priority: "high", rank: 110,
			startDate: d(-10), dueDate: d(5), estH: 14.0, directH: 0.0, slaTargetH: 24.0,
			activeMins: 570, blockedMins: 0,
			custom: map[string]any{"componente": "pricing-engine", "tipo_demanda": "Evolução", "story_points": 8},
			deps:   []string{}, createdOffsetDays: -10, updatedOffsetHours: -3,
		},
		{
			id: "wi_pli_1565", spaceKey: "PLI", code: "PLI-1565", parentID: strPtr("wi_pli_1564"), level: 2,
			itemType: "Sub-task", title: "Tabela parametrizável de alçadas regionais",
			desc: "CRUD auditado para faixas de aprovação automática.",
			area: "Sistemas", assigneeID: "usr_ip", status: "DONE", priority: "medium", rank: 111,
			startDate: d(-9), dueDate: d(-2), estH: 6.0, directH: 5.0, slaTargetH: 12.0,
			activeMins: 300, blockedMins: 0,
			custom: map[string]any{"componente": "pricing-engine", "tipo_demanda": "Evolução", "story_points": 3},
			deps:   []string{}, createdOffsetDays: -9, updatedOffsetHours: -28,
		},
		{
			id: "wi_pli_1566", spaceKey: "PLI", code: "PLI-1566", parentID: strPtr("wi_pli_1564"), level: 2,
			itemType: "Sub-task", title: "Integração webhook de aprovação CRM -> faturamento",
			desc: "Disparo assíncrono com retry exponencial e idempotência.",
			area: "Sistemas", assigneeID: "usr_la", status: "TESTE", priority: "high", rank: 112,
			startDate: d(-3), dueDate: d(4), estH: 8.0, directH: 4.5, slaTargetH: 12.0,
			activeMins: 270, blockedMins: 0,
			custom: map[string]any{"componente": "crm-webhook", "tipo_demanda": "Evolução", "story_points": 5},
			deps:   []string{"wi_pli_1565"}, createdOffsetDays: -3, updatedOffsetHours: -4,
		},
		{
			id: "wi_pli_911", spaceKey: "PLI", code: "PLI-911", parentID: nil, level: 0,
			itemType: "Bug", title: "Divergência de arredondamento tributário em simulações 12x",
			desc: "Diferença de R$ 0,02 na última parcela quando há substituição tributária interestadual.",
			area: "Comercial", assigneeID: "usr_gp", status: "BLOCKED", priority: "high", rank: 200,
			startDate: d(-8), dueDate: d(1), estH: 8.0, directH: 6.5, slaTargetH: 8.0,
			activeMins: 390, blockedMins: 240,
			blockedReason: "Aguardando validação da consultoria fiscal sobre regra ABNT NBR 5891",
			custom:        map[string]any{"componente": "tax-calc", "tipo_demanda": "Sustentação", "story_points": 5},
			deps:          []string{}, createdOffsetDays: -8, updatedOffsetHours: -7,
		},
		{
			id: "wi_pli_1204", spaceKey: "PLI", code: "PLI-1204", parentID: nil, level: 0,
			itemType: "Story", title: "Dashboard Executivo de Conversão de Funil B2B",
			desc: "Visão consolidada de win-rate, ciclo médio e ticket médio por squad comercial.",
			area: "Comercial", assigneeID: "usr_vn", status: "DONE", priority: "medium", rank: 300,
			startDate: d(-15), dueDate: d(-2), estH: 10.0, directH: 9.0, slaTargetH: 16.0,
			activeMins: 540, blockedMins: 0,
			custom: map[string]any{"componente": "analytics-b2b", "tipo_demanda": "Evolução", "story_points": 5},
			deps:   []string{}, createdOffsetDays: -15, updatedOffsetHours: -40,
		},

		// ==================== SPACE: PTI (5 items, 3 levels) ====================
		{
			id: "wi_pti_301", spaceKey: "PTI", code: "PTI-301", parentID: nil, level: 0,
			itemType: "Epic", title: "Hardening Zero-Trust & Observabilidade Cluster Produção",
			desc: "Padronização de mTLS interno, rotação de segredos e SLOs de latência P99.",
			area: "Permatech", assigneeID: "usr_yr", status: "DESENVOLVIMENTO", priority: "high", rank: 100,
			startDate: d(-12), dueDate: d(7), estH: 20.0, directH: 0.0, slaTargetH: 32.0,
			activeMins: 630, blockedMins: 0,
			custom: map[string]any{"componente": "k8s-prod", "tipo_demanda": "Sustentação", "story_points": 13},
			deps:   []string{}, createdOffsetDays: -12, updatedOffsetHours: -2,
		},
		{
			id: "wi_pti_302", spaceKey: "PTI", code: "PTI-302", parentID: strPtr("wi_pti_301"), level: 1,
			itemType: "Task", title: "Automação POL-SEGREDOS e Telemetria SRE",
			desc: "Scanner AST em CI/CD bloqueando segredos hardcoded + dashboards de latência.",
			area: "Permatech", assigneeID: "usr_yr", status: "DESENVOLVIMENTO", priority: "high", rank: 110,
			startDate: d(-10), dueDate: d(5), estH: 14.0, directH: 0.0, slaTargetH: 20.0,
			activeMins: 630, blockedMins: 0,
			custom: map[string]any{"componente": "secops-ci", "tipo_demanda": "Governança", "story_points": 8},
			deps:   []string{}, createdOffsetDays: -10, updatedOffsetHours: -2,
		},
		{
			id: "wi_pti_303", spaceKey: "PTI", code: "PTI-303", parentID: strPtr("wi_pti_302"), level: 2,
			itemType: "Sub-task", title: "Gate CI POL-SEGREDOS e rotação automática de chaves",
			desc: "Verificação obrigatória em cada Pull Request de serviços Go e Python.",
			area: "Permatech", assigneeID: "usr_yr", status: "DONE", priority: "high", rank: 111,
			startDate: d(-9), dueDate: d(-1), estH: 6.0, directH: 6.0, slaTargetH: 12.0,
			activeMins: 360, blockedMins: 0,
			custom: map[string]any{"componente": "secops-ci", "tipo_demanda": "Governança", "story_points": 5},
			deps:   []string{}, createdOffsetDays: -9, updatedOffsetHours: -22,
		},
		{
			id: "wi_pti_304", spaceKey: "PTI", code: "PTI-304", parentID: strPtr("wi_pti_302"), level: 2,
			itemType: "Sub-task", title: "Alertas SLO 99.9% e rastreamento de conexões SSE",
			desc: "Monitoramento em tempo real de clientes SSE ativos e consumo de memória.",
			area: "Permatech", assigneeID: "usr_cb", status: "HOMOLOGACAO", priority: "medium", rank: 112,
			startDate: d(-3), dueDate: d(4), estH: 6.0, directH: 4.5, slaTargetH: 12.0,
			activeMins: 270, blockedMins: 0,
			custom: map[string]any{"componente": "prometheus-sre", "tipo_demanda": "Sustentação", "story_points": 3},
			deps:   []string{"wi_pti_303"}, createdOffsetDays: -3, updatedOffsetHours: -5,
		},
		{
			id: "wi_pti_305", spaceKey: "PTI", code: "PTI-305", parentID: strPtr("wi_pti_301"), level: 1,
			itemType: "Bug", title: "Tuning proxy_buffering off no Nginx reverso para SSE",
			desc: "Garantir flush imediato (< 5ms) dos eventos SSE sem buffer intermediário.",
			area: "Permatech", assigneeID: "usr_yr", status: "ANALISE", priority: "low", rank: 120,
			startDate: d(0), dueDate: d(6), estH: 4.0, directH: 2.5, slaTargetH: 8.0,
			activeMins: 150, blockedMins: 0,
			custom: map[string]any{"componente": "nginx-gateway", "tipo_demanda": "Sustentação", "story_points": 2},
			deps:   []string{}, createdOffsetDays: -1, updatedOffsetHours: -8,
		},
	}

	insItem := s.rebind(`
		INSERT INTO work_items (
			id, space_key, code, parent_id, level, item_type, title, description, area,
			assignee_id, status, priority, lexorank, start_date, due_date,
			estimated_hours, direct_hours, sla_target_hours,
			active_business_mins, blocked_business_mins, status_changed_at, blocked_reason,
			custom_values, dependencies, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`)
	insLedger := s.rebind(`
		INSERT INTO issue_activity_ledger (id, space_key, item_id, actor_id, event_type, field_name, from_value, to_value, note, payload, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', ?)
	`)

	for _, it := range items {
		creTS := formatTimeUTC(now.AddDate(0, 0, it.createdOffsetDays))
		updTS := formatTimeUTC(now.Add(time.Duration(it.updatedOffsetHours) * time.Hour))
		customBytes, _ := json.Marshal(it.custom)
		depsBytes, _ := json.Marshal(it.deps)
		var parentArg any
		if it.parentID != nil {
			parentArg = *it.parentID
		}

		if _, err := tx.ExecContext(ctx, insItem,
			it.id, it.spaceKey, it.code, parentArg, it.level, it.itemType, it.title, it.desc, it.area,
			it.assigneeID, it.status, it.priority, it.rank, it.startDate, it.dueDate,
			it.estH, it.directH, it.slaTargetH,
			it.activeMins, it.blockedMins, nowStr, it.blockedReason,
			string(customBytes), string(depsBytes), creTS, updTS,
		); err != nil {
			return err
		}

		// Initial creation ledger event
		if _, err := tx.ExecContext(ctx, insLedger, shortID("led"), it.spaceKey, it.id, it.assigneeID, "created", "status", "", "BACKLOG", "Item registrado no espaço "+it.spaceKey, creTS); err != nil {
			return err
		}
		if it.status != "BACKLOG" {
			note := ""
			if it.blockedReason != "" {
				note = it.blockedReason
			}
			if _, err := tx.ExecContext(ctx, insLedger, shortID("led"), it.spaceKey, it.id, it.assigneeID, "status_changed", "status", "BACKLOG", it.status, note, updTS); err != nil {
				return err
			}
		}
	}

	// Add intraday ledger transitions on todayStr for usr_vp and usr_vn so PermaTrack generate-drafts has crisp intraday data
	dayAnchor, _ := time.ParseInLocation("2006-01-02", todayStr, sla.BRTLocation())
	t0930 := formatTimeUTC(time.Date(dayAnchor.Year(), dayAnchor.Month(), dayAnchor.Day(), 9, 30, 0, 0, sla.BRTLocation()))
	t1330 := formatTimeUTC(time.Date(dayAnchor.Year(), dayAnchor.Month(), dayAnchor.Day(), 13, 30, 0, 0, sla.BRTLocation()))
	t1500 := formatTimeUTC(time.Date(dayAnchor.Year(), dayAnchor.Month(), dayAnchor.Day(), 15, 0, 0, 0, sla.BRTLocation()))

	intradaySeeds := []struct {
		space, itemID, actorID, evType, fromV, toV, note, ts string
	}{
		{"PDTI", "wi_478", "usr_vp", "status_changed", "ANALISE", "DESENVOLVIMENTO", "Iniciada implementação do motor N0 de SLA útil e hub SSE", t0930},
		{"PDTI", "wi_242", "usr_vn", "status_changed", "ANALISE", "DESENVOLVIMENTO", "Validação determinística de colunas dbt no diff do PR", t0930},
		{"PDTI", "wi_242", "usr_vn", "status_changed", "DESENVOLVIMENTO", "BLOCKED", "Aguardando atualização do schema manifest Gold", t1330},
		{"PDTI", "wi_242", "usr_vn", "status_changed", "BLOCKED", "DESENVOLVIMENTO", "Manifesto atualizado; retomada da guarda Faithfulness N0", t1500},
	}
	for _, ev := range intradaySeeds {
		if _, err := tx.ExecContext(ctx, insLedger, shortID("led"), ev.space, ev.itemID, ev.actorID, ev.evType, "status", ev.fromV, ev.toV, ev.note, ev.ts); err != nil {
			return err
		}
	}

	// 5. Seed Realistic Comments
	insComment := s.rebind(`INSERT INTO item_comments (id, item_id, author_id, body, created_at) VALUES (?, ?, ?, ?, ?)`)
	comments := []struct {
		id, itemID, authorID, body string
		offsetHours                int
	}{
		{"cmt_01", "wi_246", "usr_vp", "Prioridade máxima da Sprint: garantir que nenhum PR altere métricas Gold sem validação AST + guarda `Faithfulness N0`.", -24},
		{"cmt_02", "wi_242", "usr_vn", "Guarda determinística validada contra 42 colunas da camada `dbt-gold`; falsos positivos zerados.", -3},
		{"cmt_03", "wi_187", "usr_ip", "Bloqueio registrado com ticket externo `#88412`. SLA pausado automaticamente pelo motor `N0`.", -5},
		{"cmt_04", "wi_478", "usr_cb", "Testes de concorrência do Hub SSE aprovados com latência sub-2ms.", -1},
	}
	for _, cm := range comments {
		ts := formatTimeUTC(now.Add(time.Duration(cm.offsetHours) * time.Hour))
		if _, err := tx.ExecContext(ctx, insComment, cm.id, cm.itemID, cm.authorID, cm.body, ts); err != nil {
			return err
		}
	}

	// 6. Seed Initial PermaTrack Worklogs (draft, confirmed_by_user, approved_by_manager)
	insWL := s.rebind(`
		INSERT INTO permatrack_worklogs (
			id, space_key, item_id, assignee_id, work_date,
			active_business_mins, blocked_business_mins, suggested_hours, allocated_hours, applied_hours,
			sla_status, ai_justification, final_justification, approval_status, approved_by, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`)
	yesterdayStr := brtNow.AddDate(0, 0, -1).Format("2006-01-02")
	worklogSeeds := []struct {
		id, space, itemID, assignee, wdate string
		actM, blkM                         int
		suggH, allocH, appliedH            float64
		slaSt, just, status                string
		approvedBy                         any
	}{
		{
			"wl_seed_01", "PDTI", "wi_241", "usr_vn", yesterdayStr,
			390, 0, 6.5, 6.5, 6.5, "on_track",
			"[N0 Ledger Auditado] PDTI-241 concluído em 390 min úteis (6.5h) na janela 09h-18h BRT sem bloqueios, entregando o parser AST de métricas SQL/dbt.",
			"approved_by_manager", "usr_cb",
		},
		{
			"wl_seed_02", "PDTI", "wi_235", "usr_cb", yesterdayStr,
			330, 0, 5.5, 5.5, 5.5, "on_track",
			"[N0 Ledger Auditado] PDTI-235 acumulou 330 min úteis (5.5h) na instrumentação iaops_comum de latência, tokens e fallback.",
			"confirmed_by_user", nil,
		},
		{
			"wl_seed_03", "PDTI", "wi_187", "usr_ip", yesterdayStr,
			240, 180, 4.0, 4.0, 4.0, "breached",
			"[N0 Ledger Auditado] PDTI-187 registrou 240 min úteis ativos (4.0h) de diagnóstico de paginação fiscal + 180 min úteis pausados em BLOCKED aguardando fornecedor ERP (#88412).",
			"confirmed_by_user", nil,
		},
		{
			"wl_seed_04", "PDTI", "wi_242", "usr_vn", todayStr,
			240, 60, 4.0, 4.0, 0.0, "on_track",
			"[Rascunho IA PermaTrack] PDTI-242 contabilizou 240 min úteis ativos (4.0h) na validação Faithfulness N0 e 60 min pausados em BLOCKED durante atualização do manifesto Gold.",
			"draft", nil,
		},
		{
			"wl_seed_05", "PDTI", "wi_478", "usr_vp", todayStr,
			300, 0, 5.0, 5.0, 0.0, "on_track",
			"[Rascunho IA PermaTrack] PDTI-478 contabilizou 300 min úteis ativos (5.0h) na construção do motor N0 de SLA útil (09h-18h BRT) e Hub SSE em tempo real.",
			"draft", nil,
		},
	}
	for _, w := range worklogSeeds {
		if _, err := tx.ExecContext(ctx, insWL,
			w.id, w.space, w.itemID, w.assignee, w.wdate,
			w.actM, w.blkM, w.suggH, w.allocH, w.appliedH,
			w.slaSt, w.just, w.just, w.status, w.approvedBy, nowStr, nowStr,
		); err != nil {
			return err
		}
	}

	return tx.Commit()
}
