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

export interface SpaceSchema {
  space: Space;
  my_role?: SpaceRole;
  statuses: StatusDef[];
  priorities: PriorityDef[];
  custom_fields: CustomFieldDef[];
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

export interface WorkItem {
  id: string;
  space_key: string;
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

export interface CopilotResponse {
  answer_markdown: string;
  cited_codes: string[];
  model: string;
  latency_ms: number;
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
  | 'admin';
export type KanbanGroupBy = 'none' | 'epic' | 'assignee' | 'area';
export type GanttZoom = 'today' | 'weeks' | 'months' | 'quarters';
