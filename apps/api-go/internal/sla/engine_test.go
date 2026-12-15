package sla

import (
	"testing"
	"time"

	"github.com/permaneo/permaplan-api/internal/models"
)

func TestBusinessMinutesBetween_BRTWindowAndWeekend(t *testing.T) {
	loc := BRTLocation()

	// Friday 2026-12-04 16:30 BRT -> Monday 2026-12-07 11:00 BRT
	// Friday 16:30..18:00 = 90 mins
	// Saturday & Sunday = 0 mins
	// Monday 09:00..11:00 = 120 mins
	// Total = 210 mins
	start := time.Date(2026, 12, 4, 16, 30, 0, 0, loc)
	end := time.Date(2026, 12, 7, 11, 0, 0, 0, loc)
	got := BusinessMinutesBetween(start, end)
	if got != 210 {
		t.Fatalf("expected 210 business minutes across weekend, got %d", got)
	}

	// Completely outside business hours (Tuesday 19:00 -> Wednesday 08:30 BRT) = 0 mins
	nightStart := time.Date(2026, 12, 8, 19, 0, 0, 0, loc)
	morningEnd := time.Date(2026, 12, 9, 8, 30, 0, 0, loc)
	if m := BusinessMinutesBetween(nightStart, morningEnd); m != 0 {
		t.Fatalf("expected 0 business minutes overnight, got %d", m)
	}

	// UTC timestamps converted properly to BRT (UTC-3):
	// 2026-12-08 12:00 UTC == 09:00 BRT; 2026-12-08 21:00 UTC == 18:00 BRT -> 540 mins (9h)
	utcStart := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)
	utcEnd := time.Date(2026, 12, 8, 21, 0, 0, 0, time.UTC)
	if m := BusinessMinutesBetween(utcStart, utcEnd); m != 540 {
		t.Fatalf("expected 540 business minutes for full BRT workday from UTC, got %d", m)
	}
}

func TestComputeLedgerSLADuration_PausesWhenBlocked(t *testing.T) {
	behaviors := map[string]string{
		"TODO":        "none",
		"IN_PROGRESS": "active",
		"BLOCKED":     "paused",
		"VALIDATION":  "review",
		"DONE":        "completed",
	}

	// Tuesday 2026-12-08 in BRT (UTC-3):
	// 09:00 BRT (12:00Z): created in TODO -> 0 active
	// 10:00 BRT (13:00Z): moved to IN_PROGRESS -> active from 10:00 to 12:30 (150 mins)
	// 12:30 BRT (15:30Z): moved to BLOCKED -> paused from 12:30 to 15:00 (150 blocked mins, 0 active)
	// 15:00 BRT (18:00Z): moved to VALIDATION -> active (review) from 15:00 to 17:00 (120 mins)
	// 17:00 BRT (20:00Z): moved to DONE -> completed
	events := []models.LedgerEvent{
		{EventType: "created", ToValue: "TODO", CreatedAt: "2026-12-08T12:00:00Z"},
		{EventType: "status_changed", FromValue: "TODO", ToValue: "IN_PROGRESS", CreatedAt: "2026-12-08T13:00:00Z"},
		{EventType: "status_changed", FromValue: "IN_PROGRESS", ToValue: "BLOCKED", CreatedAt: "2026-12-08T15:30:00Z"},
		{EventType: "status_changed", FromValue: "BLOCKED", ToValue: "VALIDATION", CreatedAt: "2026-12-08T18:00:00Z"},
		{EventType: "status_changed", FromValue: "VALIDATION", ToValue: "DONE", CreatedAt: "2026-12-08T20:00:00Z"},
	}
	endRef := time.Date(2026, 12, 8, 22, 0, 0, 0, time.UTC)

	active, blocked := ComputeLedgerSLADuration(events, behaviors, endRef)
	if active != 270 {
		t.Fatalf("expected 270 active business mins (150 + 120), got %d", active)
	}
	if blocked != 150 {
		t.Fatalf("expected 150 blocked business mins, got %d", blocked)
	}
}

func TestProportionalDailyHours_CapsAt8Hours(t *testing.T) {
	// Suppose user worked across 3 parallel tickets totaling 600 active business minutes (10h)
	raw := map[string]int{
		"wi_a": 300, // 50% -> 4.0h
		"wi_b": 180, // 30% -> 2.4h
		"wi_c": 120, // 20% -> 1.6h
	}
	alloc := ProportionalDailyHours(raw, 8.0)
	sum := Round1(alloc["wi_a"] + alloc["wi_b"] + alloc["wi_c"])
	if sum != 8.0 {
		t.Fatalf("expected capped sum of 8.0h, got %.1f (%v)", sum, alloc)
	}
	if alloc["wi_a"] != 4.0 || alloc["wi_b"] != 2.4 || alloc["wi_c"] != 1.6 {
		t.Fatalf("unexpected proportional split: %v", alloc)
	}
}

func TestBuildTreeAndRollup_ThreeLevelsAndProgress(t *testing.T) {
	epicID := "wi_epic"
	taskID := "wi_task1"
	behaviors := map[string]string{
		"TODO":        "none",
		"IN_PROGRESS": "active",
		"DONE":        "completed",
	}

	items := []*models.WorkItem{
		{ID: epicID, Code: "PDTI-246", ItemType: "Epic", Title: "E7", Status: "IN_PROGRESS", DirectHours: 99.0, Lexorank: 100},
		{ID: taskID, ParentID: &epicID, Code: "PDTI-234", ItemType: "Task", Title: "T1", Status: "IN_PROGRESS", DirectHours: 50.0, Lexorank: 200},
		{ID: "wi_sub1", ParentID: &taskID, Code: "PDTI-241", ItemType: "Sub-task", Title: "S1", Status: "DONE", DirectHours: 6.5, Lexorank: 300},
		{ID: "wi_sub2", ParentID: &taskID, Code: "PDTI-242", ItemType: "Sub-task", Title: "S2", Status: "IN_PROGRESS", DirectHours: 4.0, Lexorank: 400},
		{ID: "wi_task2", ParentID: &epicID, Code: "PDTI-235", ItemType: "Task", Title: "T2", Status: "TODO", DirectHours: 3.5, Lexorank: 500},
	}

	_, tree, total := BuildTreeAndRollup(items, behaviors, "2026-12-08")
	if len(tree) != 1 {
		t.Fatalf("expected 1 root epic, got %d", len(tree))
	}
	epic := tree[0]
	// Leaves: 6.5 + 4.0 + 3.5 = 14.0 (parent DirectHours 99.0 and 50.0 must be ignored!)
	if epic.AllocatedHours != 14.0 || total != 14.0 {
		t.Fatalf("expected recursive rollup 14.0h on epic, got %.1f (total %.1f)", epic.AllocatedHours, total)
	}
	if epic.Children[0].AllocatedHours != 10.5 {
		t.Fatalf("expected task1 rollup 10.5h, got %.1f", epic.Children[0].AllocatedHours)
	}
	pb := epic.ProgressBreakdown
	if pb.DonePct+pb.ActivePct+pb.TodoPct != 100 {
		t.Fatalf("expected progress breakdown to sum to 100%%, got %+v", pb)
	}
}

func TestCascadeGanttDates_ShiftsDependentsDeterministically(t *testing.T) {
	items := []*models.WorkItem{
		{ID: "wi_1", Code: "PDTI-1", StartDate: "2026-12-01", DueDate: "2026-12-05"},
		{ID: "wi_2", Code: "PDTI-2", StartDate: "2026-12-06", DueDate: "2026-12-08", Dependencies: []string{"wi_1"}},
		{ID: "wi_3", Code: "PDTI-3", StartDate: "2026-12-09", DueDate: "2026-12-10", Dependencies: []string{"PDTI-2"}},
	}

	updates := CascadeGanttDates(items, "wi_1", "2026-12-03", "2026-12-10")
	if len(updates) != 2 {
		t.Fatalf("expected 2 cascaded updates, got %d (%+v)", len(updates), updates)
	}
	if updates[0].ItemID != "wi_2" || updates[0].StartDate != "2026-12-11" || updates[0].DueDate != "2026-12-13" {
		t.Fatalf("unexpected wi_2 cascade: %+v", updates[0])
	}
	if updates[1].ItemID != "wi_3" || updates[1].StartDate != "2026-12-14" || updates[1].DueDate != "2026-12-15" {
		t.Fatalf("unexpected wi_3 cascade: %+v", updates[1])
	}
}
