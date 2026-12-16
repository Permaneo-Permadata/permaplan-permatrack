package models

import "strings"

// NormalizeEmail trims whitespace and lowercases an email address for canonical IAM matching.
func NormalizeEmail(email string) string {
	return strings.ToLower(strings.TrimSpace(email))
}

// IsMainAdminEmail returns true strictly for the two immutable Global Main Admins.
func IsMainAdminEmail(email string) bool {
	switch NormalizeEmail(email) {
	case "vinicius.pinheiro@grupopermaneo.com.br", "guilherme.pandur@grupopermaneo.com.br":
		return true
	default:
		return false
	}
}

type User struct {
	ID           string `json:"id"`
	Name         string `json:"name"`
	Email        string `json:"email"`
	Initials     string `json:"initials"`
	Area         string `json:"area"`
	Role         string `json:"role"`
	Active       bool   `json:"active"`
	AvatarURL    string `json:"avatar_url"`
	IsMainAdmin  bool   `json:"is_main_admin"`
	CreatedAt    string `json:"created_at"`
	PasswordHash string `json:"-"`
}

type AuditEntry struct {
	ID             string `json:"id"`
	ActorID        string `json:"actor_id"`
	ActorName      string `json:"actor_name"`
	TargetUserID   string `json:"target_user_id"`
	TargetUserName string `json:"target_user_name"`
	Action         string `json:"action"`
	OldValue       string `json:"old_value"`
	NewValue       string `json:"new_value"`
	Details        string `json:"details"`
	CreatedAt      string `json:"created_at"`
}

type Space struct {
	ID          string   `json:"id"`
	Key         string   `json:"key"`
	Name        string   `json:"name"`
	Description string   `json:"description"`
	MyRole      string   `json:"my_role,omitempty"`
	CoOwners    []string `json:"co_owners"`
	NextSeq     int64    `json:"-"`
	WidgetOrder []string `json:"-"`
}

type SpaceMember struct {
	ID        string `json:"id"`
	SpaceKey  string `json:"space_key"`
	UserEmail string `json:"user_email"`
	UserID    string `json:"user_id,omitempty"`
	Name      string `json:"name"`
	Initials  string `json:"initials"`
	Area      string `json:"area,omitempty"`
	Active    bool   `json:"active"`
	SpaceRole string `json:"space_role"`
	GrantedBy string `json:"granted_by"`
	CreatedAt string `json:"created_at"`
	UpdatedAt string `json:"updated_at,omitempty"`
}

// OrgArea represents a single organizational sector/department (e.g. Financeiro, Dados & IA, Jurídico, Marketing).
// Each collaborator belongs to one organizational Area (users.area).
type OrgArea struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description"`
	Color       string `json:"color"`
	MemberCount int    `json:"member_count"`
	CreatedAt   string `json:"created_at"`
	UpdatedAt   string `json:"updated_at,omitempty"`
}

// OrgGroupMember represents an individual collaborator selected into a cross-functional Group.
type OrgGroupMember struct {
	UserID   string `json:"user_id"`
	Name     string `json:"name"`
	Email    string `json:"email"`
	Initials string `json:"initials"`
	Area     string `json:"area"`
	Active   bool   `json:"active"`
	AddedAt  string `json:"added_at,omitempty"`
}

// OrgGroup represents a cross-area multidisciplinary squad/initiative (e.g. "Campanha XPTO" mixing Marketing, Dados, Comercial).
type OrgGroup struct {
	ID            string           `json:"id"`
	Name          string           `json:"name"`
	Slug          string           `json:"slug"`
	Description   string           `json:"description"`
	Color         string           `json:"color"`
	MemberCount   int              `json:"member_count"`
	AreaBreakdown map[string]int   `json:"area_breakdown"`
	Members       []OrgGroupMember `json:"members"`
	CreatedBy     string           `json:"created_by,omitempty"`
	CreatedAt     string           `json:"created_at"`
	UpdatedAt     string           `json:"updated_at,omitempty"`
}

type StatusDef struct {
	ID           string `json:"id"`
	SpaceKey     string `json:"space_key,omitempty"`
	Key          string `json:"key"`
	Label        string `json:"label"`
	Color        string `json:"color"`
	Position     int    `json:"position"`
	SLABehavior  string `json:"sla_behavior"`
	RequiresNote bool   `json:"requires_note"`
	WIPLimit     int    `json:"wip_limit"`
}

type PriorityDef struct {
	ID       string `json:"id"`
	SpaceKey string `json:"space_key,omitempty"`
	Key      string `json:"key"`
	Label    string `json:"label"`
	Color    string `json:"color"`
	Position int    `json:"position"`
}

type CustomFieldDef struct {
	ID           string   `json:"id"`
	SpaceKey     string   `json:"space_key,omitempty"`
	FieldKey     string   `json:"field_key"`
	Label        string   `json:"label"`
	FieldType    string   `json:"field_type"`
	Required     bool     `json:"required"`
	Options      []string `json:"options"`
	Position     int      `json:"position"`
	ShowInGrid   bool     `json:"show_in_grid"`
	ShowInTicket bool     `json:"show_in_ticket"`
}

type SpaceMemberInput struct {
	Email     string `json:"email"`
	Name      string `json:"name,omitempty"`
	SpaceRole string `json:"space_role"`
}

type SpaceWorkflowConfig struct {
	SpaceKey                string `json:"space_key"`
	RequireAssigneeOnActive bool   `json:"require_assignee_on_active"`
	RequireNoteOnBlocked    bool   `json:"require_note_on_blocked"`
	EnforceWIPLimit         bool   `json:"enforce_wip_limit"`
	UpdatedAt               string `json:"updated_at,omitempty"`
}

type WorkItemAttachment struct {
	ID             string `json:"id"`
	ItemID         string `json:"item_id"`
	SpaceKey       string `json:"space_key"`
	Filename       string `json:"filename"`
	ContentType    string `json:"content_type"`
	SizeBytes      int64  `json:"size_bytes"`
	UploadedByID   string `json:"uploaded_by_id"`
	UploadedByName string `json:"uploaded_by_name"`
	CreatedAt      string `json:"created_at"`
}

type SpaceSchema struct {
	Space        Space               `json:"space"`
	MyRole       string              `json:"my_role"`
	Statuses     []StatusDef         `json:"statuses"`
	Priorities   []PriorityDef       `json:"priorities"`
	CustomFields []CustomFieldDef    `json:"custom_fields"`
	Workflow     SpaceWorkflowConfig `json:"workflow"`
}

// DefaultSpaceStatuses returns the canonical 7 Kanban statuses seeded in every new or migrated Space.
func DefaultSpaceStatuses() []StatusDef {
	return []StatusDef{
		{Key: "BACKLOG", Label: "Backlog", Color: "#FFFFFF", Position: 100, SLABehavior: "none", RequiresNote: false, WIPLimit: 0},
		{Key: "ANALISE", Label: "Análise", Color: "#3B82F6", Position: 200, SLABehavior: "active", RequiresNote: false, WIPLimit: 0},
		{Key: "DESENVOLVIMENTO", Label: "Desenvolvimento", Color: "#EAB308", Position: 300, SLABehavior: "active", RequiresNote: false, WIPLimit: 0},
		{Key: "TESTE", Label: "Teste", Color: "#EA580C", Position: 400, SLABehavior: "review", RequiresNote: false, WIPLimit: 0},
		{Key: "HOMOLOGACAO", Label: "Homologação", Color: "#EA580C", Position: 500, SLABehavior: "review", RequiresNote: false, WIPLimit: 0},
		{Key: "DONE", Label: "Concluído", Color: "#22A06B", Position: 600, SLABehavior: "completed", RequiresNote: false, WIPLimit: 0},
		{Key: "BLOCKED", Label: "Block/Standby", Color: "#DC4C4C", Position: 700, SLABehavior: "paused", RequiresNote: true, WIPLimit: 0},
	}
}

// DefaultSpacePriorities returns the canonical 3 priorities seeded in every new or migrated Space.
func DefaultSpacePriorities() []PriorityDef {
	return []PriorityDef{
		{Key: "low", Label: "Baixa", Color: "#64748B", Position: 100},
		{Key: "medium", Label: "Média", Color: "#3B82F6", Position: 200},
		{Key: "high", Label: "Alta", Color: "#EA580C", Position: 300},
	}
}

type ProgressBreakdown struct {
	DonePct       int `json:"done_pct"`
	ActivePct     int `json:"active_pct"`
	TodoPct       int `json:"todo_pct"`
	ChildrenCount int `json:"children_count"`
}

type WorkItem struct {
	ID                  string            `json:"id"`
	SpaceKey            string            `json:"space_key"`
	SpaceName           string            `json:"space_name,omitempty"`
	Code                string            `json:"code"`
	ParentID            *string           `json:"parent_id"`
	ParentCode          string            `json:"parent_code"`
	ParentTitle         string            `json:"parent_title"`
	Level               int               `json:"level"`
	ItemType            string            `json:"item_type"`
	Title               string            `json:"title"`
	Description         string            `json:"description"`
	Area                string            `json:"area"`
	AssigneeID          string            `json:"assignee_id"`
	AssigneeName        string            `json:"assignee_name"`
	AssigneeInitials    string            `json:"assignee_initials"`
	Status              string            `json:"status"`
	Priority            string            `json:"priority"`
	Lexorank            float64           `json:"lexorank"`
	StartDate           string            `json:"start_date"`
	DueDate             string            `json:"due_date"`
	CreatedAt           string            `json:"created_at"`
	UpdatedAt           string            `json:"updated_at"`
	EstimatedHours      float64           `json:"estimated_hours"`
	DirectHours         float64           `json:"direct_hours"`
	AllocatedHours      float64           `json:"allocated_hours"`
	SLATargetHours      float64           `json:"sla_target_hours"`
	ActiveBusinessMins  int               `json:"active_business_mins"`
	BlockedBusinessMins int               `json:"blocked_business_mins"`
	SLAStatus           string            `json:"sla_status"`
	BlockedReason       string            `json:"blocked_reason"`
	CustomValues        map[string]any    `json:"custom_values"`
	Dependencies        []string          `json:"dependencies"`
	Touches             []string          `json:"touches,omitempty"`
	Conflicts           []ConflictAlert   `json:"conflicts,omitempty"`
	ProgressBreakdown   ProgressBreakdown `json:"progress_breakdown"`
	Children            []*WorkItem       `json:"children"`
	StatusChangedAt     string            `json:"-"`
}

type ConflictAlert struct {
	Kind        string `json:"kind"`
	Severity    string `json:"severity"`
	RelatedCode string `json:"related_code,omitempty"`
	Resource    string `json:"resource,omitempty"`
	Message     string `json:"message"`
}

type ConflictsSummary struct {
	TotalAlerts        int `json:"total_alerts"`
	ResourceCollisions int `json:"resource_collisions"`
	AssigneeOverloads  int `json:"assignee_overloads"`
}

type ProposedAction struct {
	ID             string  `json:"id"`
	ActionType     string  `json:"action_type"`
	SpaceKey       string  `json:"space_key"`
	Title          string  `json:"title,omitempty"`
	Description    string  `json:"description,omitempty"`
	ItemType       string  `json:"item_type,omitempty"`
	Priority       string  `json:"priority,omitempty"`
	Status         string  `json:"status,omitempty"`
	Area           string  `json:"area,omitempty"`
	AssigneeID     string  `json:"assignee_id,omitempty"`
	AssigneeName   string  `json:"assignee_name,omitempty"`
	ParentRef      string  `json:"parent_ref,omitempty"`
	ItemCode       string  `json:"item_code,omitempty"`
	DueDate        string  `json:"due_date,omitempty"`
	EstimatedHours float64 `json:"estimated_hours,omitempty"`
	Reason         string  `json:"reason,omitempty"`
}

type SuggestedSubtask struct {
	Title          string  `json:"title"`
	ItemType       string  `json:"item_type"`
	Priority       string  `json:"priority"`
	EstimatedHours float64 `json:"estimated_hours"`
	Area           string  `json:"area,omitempty"`
}

type FinOpsEntry struct {
	Timestamp string  `json:"timestamp,omitempty"`
	Route     string  `json:"route,omitempty"`
	Model     string  `json:"model,omitempty"`
	CostUSD   float64 `json:"cost_usd"`
	TokensIn  int     `json:"tokens_in,omitempty"`
	TokensOut int     `json:"tokens_out,omitempty"`
	SpaceKey  string  `json:"space_key,omitempty"`
}

type FinOpsStatus struct {
	Spend24hUSD        float64       `json:"spend_24h_usd"`
	MaxCostUSD24h      float64       `json:"max_cost_usd_24h"`
	RemainingUSD       float64       `json:"remaining_usd"`
	BudgetExceeded     bool          `json:"budget_exceeded"`
	Calls24h           int           `json:"calls_24h"`
	RecentEntries      []FinOpsEntry `json:"recent_entries,omitempty"`
	OIDCJWKSEnabled    bool          `json:"oidc_jwks_enabled"`
	OriginGuardEnabled bool          `json:"origin_guard_enabled"`
	SandboxMode        bool          `json:"sandbox_mode"`
}

type CardPlanResponse struct {
	RefinedDescription  string             `json:"refined_description"`
	AcceptanceCriteria  []string           `json:"acceptance_criteria"`
	ClarifyingQuestions []string           `json:"clarifying_questions"`
	SuggestedSubtasks   []SuggestedSubtask `json:"suggested_subtasks"`
	SuggestedTouches    []string           `json:"suggested_touches"`
	Model               string             `json:"model"`
	EngineMode          string             `json:"engine_mode"`
	LatencyMs           int64              `json:"latency_ms"`
	Spend24h            *FinOpsStatus      `json:"spend_24h,omitempty"`
}

type AgentRunWebhookRequest struct {
	ItemID       string   `json:"item_id"`
	ItemCode     string   `json:"item_code"`
	EventType    string   `json:"event_type"`
	AgentName    string   `json:"agent_name"`
	Branch       string   `json:"branch"`
	PRURL        string   `json:"pr_url"`
	Commits      []string `json:"commits"`
	TokensIn     int      `json:"tokens_in"`
	TokensOut    int      `json:"tokens_out"`
	CostUSD      float64  `json:"cost_usd"`
	DurationMins int      `json:"duration_mins"`
	Summary      string   `json:"summary"`
}

type Comment struct {
	ID             string `json:"id"`
	ItemID         string `json:"item_id"`
	AuthorID       string `json:"author_id"`
	AuthorName     string `json:"author_name"`
	AuthorInitials string `json:"author_initials"`
	Body           string `json:"body"`
	CreatedAt      string `json:"created_at"`
}

type LedgerEvent struct {
	ID            string         `json:"id"`
	SpaceKey      string         `json:"space_key"`
	ItemID        string         `json:"item_id"`
	ActorID       string         `json:"actor_id"`
	ActorName     string         `json:"actor_name"`
	ActorInitials string         `json:"actor_initials"`
	EventType     string         `json:"event_type"`
	FieldName     string         `json:"field_name"`
	FromValue     string         `json:"from_value"`
	ToValue       string         `json:"to_value"`
	Note          string         `json:"note"`
	Payload       map[string]any `json:"payload,omitempty"`
	CreatedAt     string         `json:"created_at"`
}

type Worklog struct {
	ID                  string  `json:"id"`
	SpaceKey            string  `json:"space_key"`
	ItemID              string  `json:"item_id"`
	ItemCode            string  `json:"item_code"`
	ItemTitle           string  `json:"item_title"`
	AssigneeID          string  `json:"assignee_id"`
	AssigneeName        string  `json:"assignee_name"`
	AssigneeInitials    string  `json:"assignee_initials"`
	Area                string  `json:"area"`
	WorkDate            string  `json:"work_date"`
	ActiveBusinessMins  int     `json:"active_business_mins"`
	BlockedBusinessMins int     `json:"blocked_business_mins"`
	SuggestedHours      float64 `json:"suggested_hours"`
	AllocatedHours      float64 `json:"allocated_hours"`
	AppliedHours        float64 `json:"-"`
	SLAStatus           string  `json:"sla_status"`
	AIJustification     string  `json:"ai_justification"`
	FinalJustification  string  `json:"final_justification"`
	ApprovalStatus      string  `json:"approval_status"`
	ApprovedBy          string  `json:"approved_by"`
	CreatedAt           string  `json:"created_at"`
	UpdatedAt           string  `json:"updated_at"`
}

type WorklogSummary struct {
	TotalHours         float64 `json:"total_hours"`
	DraftHours         float64 `json:"draft_hours"`
	ConfirmedHours     float64 `json:"confirmed_hours"`
	ApprovedHours      float64 `json:"approved_hours"`
	DailyCapacityHours float64 `json:"daily_capacity_hours"`
	DraftCount         int     `json:"draft_count"`
	ConfirmedCount     int     `json:"confirmed_count"`
	ApprovedCount      int     `json:"approved_count"`
	SLAOnTrackPct      float64 `json:"sla_on_track_pct"`
}

type KPIs7D struct {
	Completed7D int `json:"completed_7d"`
	Updated7D   int `json:"updated_7d"`
	Created7D   int `json:"created_7d"`
	DueNext7D   int `json:"due_next_7d"`
}

type StatusCount struct {
	Key   string `json:"key"`
	Label string `json:"label"`
	Color string `json:"color"`
	Count int    `json:"count"`
}

type TypeCount struct {
	Type  string `json:"type"`
	Count int    `json:"count"`
}

type AssigneeMetric struct {
	AssigneeID     string  `json:"assignee_id"`
	Name           string  `json:"name"`
	Initials       string  `json:"initials"`
	Count          int     `json:"count"`
	AllocatedHours float64 `json:"allocated_hours"`
}

type SLASummary struct {
	OnTrackCount    int     `json:"on_track_count"`
	AtRiskCount     int     `json:"at_risk_count"`
	BreachedCount   int     `json:"breached_count"`
	CompliancePct   float64 `json:"compliance_pct"`
	AvgActiveHours  float64 `json:"avg_active_hours"`
	AvgBlockedHours float64 `json:"avg_blocked_hours"`
}

type AreaHours struct {
	Area  string  `json:"area"`
	Hours float64 `json:"hours"`
}

type OverviewResponse struct {
	KPIs7D      KPIs7D           `json:"kpis_7d"`
	TotalItems  int              `json:"total_items"`
	ByStatus    []StatusCount    `json:"by_status"`
	ByType      []TypeCount      `json:"by_type"`
	ByAssignee  []AssigneeMetric `json:"by_assignee"`
	SLASummary  SLASummary       `json:"sla_summary"`
	HoursByArea []AreaHours      `json:"hours_by_area"`
	WidgetOrder []string         `json:"widget_order"`
}
