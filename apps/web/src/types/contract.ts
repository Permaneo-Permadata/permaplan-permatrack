export type Role = 'viewer' | 'edit' | 'manager' | 'admin';

export type SpaceRole = 'main_admin' | 'space_admin' | 'editor' | 'user';

export interface User {
  id: string;
  name: string;
  email: string;
  initials: string;
  area: string;
  role: Role;
  active?: boolean;
  avatar_url?: string;
  is_main_admin?: boolean;
}

export interface AuditEntry {
  id: string;
  actor_id?: string;
  actor_name?: string;
  action: string;
  target?: string;
  details?: string;
  created_at: string;
}

export interface Space {
  id: string;
  key: string;
  name: string;
  description?: string;
  my_role?: SpaceRole;
  co_owners?: string[];
}

export interface SpaceMember {
  id: string;
  space_key: string;
  user_email: string;
  user_id?: string;
  name: string;
  initials: string;
  area?: string;
  active: boolean;
  space_role: 'space_admin' | 'editor' | 'user';
  granted_by: string;
  created_at: string;
}

export interface OrgArea {
  id: string;
  name: string;
  description: string;
  color: string;
  member_count: number;
  created_at: string;
  updated_at?: string;
}

export interface OrgGroupMember {
  user_id: string;
  name: string;
  email: string;
  initials: string;
  area: string;
  active: boolean;
  added_at?: string;
}

export interface OrgGroup {
  id: string;
  name: string;
  slug: string;
  description: string;
  color: string;
  member_count: number;
  area_breakdown: Record<string, number>;
  members: OrgGroupMember[];
  created_by?: string;
  created_at: string;
  updated_at?: string;
}

export type SlaBehavior = 'none' | 'active' | 'paused' | 'review' | 'completed';

export interface StatusDef {
  id: string;
  key: string;
  label: string;
  color: string;
  position: number;
  sla_behavior: SlaBehavior;
  requires_note: boolean;
  wip_limit: number;
}

export interface PriorityDef {
  id: string;
  space_key?: string;
  key: string;
  label: string;
  color: string;
  position: number;
}

export type CustomFieldType = 'text' | 'number' | 'enum' | 'date' | 'boolean';

export interface CustomFieldDef {
  id: string;
  field_key: string;
  label: string;
  field_type: CustomFieldType;
  required: boolean;
  options: string[];
  position: number;
  show_in_grid: boolean;
  show_in_ticket: boolean;
}

export interface SpaceMemberInput {
  email: string;
  name?: string;
  space_role: 'space_admin' | 'editor' | 'user';
}

export interface SpaceWorkflowConfig {
  space_key: string;
  require_assignee_on_active: boolean;
  require_note_on_blocked: boolean;
  enforce_wip_limit: boolean;
  updated_at?: string;
}

export interface WorkItemAttachment {
  id: string;
  item_id: string;
  space_key: string;
  filename: string;
  content_type: string;
  size_bytes: number;
  uploaded_by_id: string;
  uploaded_by_name: string;
  created_at: string;
}

export interface SpaceSchema {
  space: Space;
  my_role?: SpaceRole;
  statuses: StatusDef[];
  priorities: PriorityDef[];
  custom_fields: CustomFieldDef[];
  workflow?: SpaceWorkflowConfig;
}

export type ItemType = 'Epic' | 'Task' | 'Story' | 'Bug' | 'Sub-task';
export type Priority = string;
export type SlaStatus = 'on_track' | 'at_risk' | 'breached' | 'completed' | 'paused';

export interface ProgressBreakdown {
  done_pct: number;
  active_pct: number;
  todo_pct: number;
  children_count: number;
}

export interface ConflictAlert {
  kind: 'resource_collision' | 'assignee_overload' | string;
  severity: 'warning' | 'critical' | string;
  related_code?: string;
  resource?: string;
  message: string;
}

export interface WorkItem {
  id: string;
  space_key: string;
  space_name?: string;
  code: string;
  parent_id: string | null;
  parent_code: string;
  parent_title: string;
  level: number;
  item_type: ItemType;
  title: string;
  description: string;
  area: string;
  assignee_id: string;
  assignee_name: string;
  assignee_initials: string;
  status: string;
  priority: Priority;
  lexorank: number;
  start_date: string;
  due_date: string;
  created_at: string;
  updated_at: string;
  estimated_hours: number;
  direct_hours: number;
  allocated_hours: number;
  sla_target_hours: number;
  active_business_mins: number;
  blocked_business_mins: number;
  sla_status: SlaStatus | string;
  blocked_reason: string;
  custom_values: Record<string, unknown>;
  dependencies: string[];
  touches?: string[];
  conflicts?: ConflictAlert[];
  progress_breakdown: ProgressBreakdown;
  children: WorkItem[];
}

export interface ItemsListResponse {
  flat_items: WorkItem[];
  tree_items: WorkItem[];
  total_count: number;
  total_rollup_hours: number;
}

export interface Comment {
  id: string;
  item_id: string;
  author_id: string;
  author_name: string;
  author_initials: string;
  body: string;
  created_at: string;
}

export interface LedgerEvent {
  id: string;
  item_id: string;
  actor_id?: string;
  actor_name: string;
  actor_initials?: string;
  event_type: string;
  field_name?: string;
  old_value?: string;
  new_value?: string;
  note?: string;
  created_at: string;
}

export interface ItemDetailResponse {
  item: WorkItem;
  comments: Comment[];
  ledger: LedgerEvent[];
  subtasks: WorkItem[];
}

export type OverviewWidgetId = 'kpis_7d' | 'donuts_row' | 'sla_health' | 'hours_allocation';

export interface OverviewStatusSlice {
  key: string;
  label: string;
  color: string;
  count: number;
}

export interface OverviewTypeSlice {
  type: string;
  count: number;
}

export interface OverviewAssigneeSlice {
  assignee_id: string;
  name: string;
  initials: string;
  count: number;
  allocated_hours: number;
}

export interface OverviewAreaHours {
  area: string;
  hours: number;
}

export interface OverviewResponse {
  kpis_7d: {
    completed_7d: number;
    updated_7d: number;
    created_7d: number;
    due_next_7d: number;
  };
  total_items: number;
  by_status: OverviewStatusSlice[];
  by_type: OverviewTypeSlice[];
  by_assignee: OverviewAssigneeSlice[];
  sla_summary: {
    on_track_count: number;
    at_risk_count: number;
    breached_count: number;
    compliance_pct: number;
    avg_active_hours: number;
    avg_blocked_hours: number;
  };
  hours_by_area: OverviewAreaHours[];
  widget_order: OverviewWidgetId[];
}

export type ApprovalStatus = 'draft' | 'confirmed_by_user' | 'approved_by_manager';

export interface PermaTrackWorklog {
  id: string;
  space_key: string;
  item_id: string;
  item_code: string;
  item_title: string;
  assignee_id: string;
  assignee_name: string;
  assignee_initials: string;
  work_date: string;
  suggested_hours: number;
  allocated_hours: number;
  active_business_mins: number;
  blocked_business_mins: number;
  sla_status: string;
  ai_justification: string;
  final_justification: string;
  approval_status: ApprovalStatus;
  faithfulness_score?: number;
  updated_at?: string;
}

export interface WorklogsResponse {
  worklogs: PermaTrackWorklog[];
  total_allocated_hours: number;
  daily_capacity_hours: number;
}

export interface FinOpsSpendEntry {
  ts?: string;
  route?: string;
  model?: string;
  tokens_in?: number;
  tokens_out?: number;
  cost_usd?: number;
}

export interface FinOpsStatus {
  spend_24h_usd: number;
  max_cost_usd_24h: number;
  remaining_usd: number;
  budget_exceeded: boolean;
  calls_24h: number;
  recent_entries?: FinOpsSpendEntry[];
  oidc_jwks_enabled?: boolean;
  origin_guard_enabled?: boolean;
  sandbox_mode?: boolean;
}

export type ProposedActionType = 'create_item' | 'move_status' | 'assign_user';

export interface ProposedAction {
  id: string;
  action_type: ProposedActionType | string;
  space_key?: string;
  title: string;
  description?: string;
  item_type?: ItemType;
  priority?: Priority;
  status?: string;
  area?: string;
  assignee_id?: string;
  assignee_name?: string;
  parent_ref?: string;
  item_code?: string;
  due_date?: string;
  estimated_hours?: number;
  reason?: string;
}

export interface CopilotResponse {
  answer_markdown: string;
  cited_codes: string[];
  proposed_actions?: ProposedAction[];
  questions?: string[];
  model: string;
  engine_mode?: string;
  latency_ms: number;
  spend_24h?: FinOpsStatus;
}

export interface ApplyCopilotActionsResponse {
  ok: boolean;
  applied_count: number;
  created_items?: WorkItem[];
  updated_items?: WorkItem[];
}

export interface CardPlanSubtask {
  title: string;
  item_type?: ItemType;
  priority?: Priority;
  estimated_hours?: number;
  area?: string;
}

export interface CardPlanResponse {
  refined_description: string;
  acceptance_criteria: string[];
  clarifying_questions: string[];
  suggested_subtasks: CardPlanSubtask[];
  suggested_touches: string[];
  model?: string;
  engine_mode?: string;
  latency_ms?: number;
  spend_24h?: FinOpsStatus;
}

export interface ApplyWorkItemPlanRequest {
  refined_description: string;
  acceptance_criteria: string[];
  suggested_touches: string[];
  subtasks: CardPlanSubtask[];
}

export interface ApplyWorkItemPlanResponse {
  ok: boolean;
  item: WorkItem;
  created_subtasks?: WorkItem[];
}

export interface CombinedConflictsSummary {
  total_alerts: number;
  resource_collisions: number;
  assignee_overloads: number;
}

export interface CombinedItemsResponse {
  spaces_included: Space[];
  group_applied?: { id: string; name: string } | null;
  items: WorkItem[];
  flat: WorkItem[];
  conflicts_summary?: CombinedConflictsSummary;
}

export type AgentRunEventType =
  | 'pr_opened'
  | 'pr_merged'
  | 'agent_completed'
  | 'agent_failed';

export interface AgentRunPayload {
  item_id?: string;
  item_code?: string;
  event_type: AgentRunEventType;
  agent_name?: string;
  branch?: string;
  pr_url?: string;
  commits?: string[];
  tokens_in?: number;
  tokens_out?: number;
  cost_usd?: number;
  duration_mins?: number;
  summary?: string;
}

export interface AgentRunResponse {
  ok: boolean;
  item?: WorkItem;
  worklog?: PermaTrackWorklog;
  ledger_event_id?: string;
}

export interface AiPlannedTask {
  title: string;
  description?: string;
  item_type?: ItemType;
  estimated_hours: number;
  priority: Priority;
  suggested_assignee_id?: string;
  suggested_assignee_name?: string;
  area?: string;
  start_date?: string;
  due_date?: string;
}

export interface AiPlanEpicRequest {
  title: string;
  objective: string;
}

export interface AiPlanEpicResponse {
  epic: {
    title: string;
    description?: string;
    priority?: Priority;
    estimated_hours?: number;
    area?: string;
    start_date?: string;
    due_date?: string;
  };
  tasks: AiPlannedTask[];
  model?: string;
  latency_ms?: number;
}

export interface GanttCascadeRequest {
  item_id: string;
  start_date: string;
  due_date: string;
}

export interface GanttCascadeResponse {
  updated_items?: WorkItem[];
  cascaded_count?: number;
}

export type ViewMode =
  | 'overview'
  | 'kanban'
  | 'grid'
  | 'project'
  | 'permatrack'
  | 'space_settings'
  | 'admin';
export type KanbanGroupBy = 'none' | 'epic' | 'assignee' | 'area';
export type GanttZoom = 'today' | 'weeks' | 'months' | 'quarters';
