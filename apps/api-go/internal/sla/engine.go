package sla

import (
	"math"
	"sort"
	"time"
	_ "time/tzdata"

	"github.com/permaneo/permaplan-api/internal/models"
)

const (
	BusinessStartHour = 9
	BusinessEndHour   = 18
	DefaultDailyCap   = 8.0
)

var brtLoc *time.Location

func init() {
	loc, err := time.LoadLocation("America/Sao_Paulo")
	if err != nil {
		loc = time.FixedZone("BRT", -3*3600)
	}
	brtLoc = loc
}

// BRTLocation returns the America/Sao_Paulo (UTC-3) location.
func BRTLocation() *time.Location {
	return brtLoc
}

// Round1 rounds a float64 to 1 decimal place cleanly.
func Round1(v float64) float64 {
	return math.Round(v*10) / 10
}

// BusinessMinutesBetween computes exact N0 business minutes between [start, end]
// strictly within Monday–Friday 09:00–18:00 BRT (America/Sao_Paulo).
func BusinessMinutesBetween(start, end time.Time) int {
	if !end.After(start) {
		return 0
	}
	s := start.In(brtLoc)
	e := end.In(brtLoc)

	curDay := time.Date(s.Year(), s.Month(), s.Day(), 0, 0, 0, 0, brtLoc)
	lastDay := time.Date(e.Year(), e.Month(), e.Day(), 0, 0, 0, 0, brtLoc)

	var totalSeconds float64
	for !curDay.After(lastDay) {
		wd := curDay.Weekday()
		if wd != time.Saturday && wd != time.Sunday {
			winStart := time.Date(curDay.Year(), curDay.Month(), curDay.Day(), BusinessStartHour, 0, 0, 0, brtLoc)
			winEnd := time.Date(curDay.Year(), curDay.Month(), curDay.Day(), BusinessEndHour, 0, 0, 0, brtLoc)

			segStart := s
			if winStart.After(segStart) {
				segStart = winStart
			}
			segEnd := e
			if winEnd.Before(segEnd) {
				segEnd = winEnd
			}
			if segEnd.After(segStart) {
				totalSeconds += segEnd.Sub(segStart).Seconds()
			}
		}
		curDay = curDay.AddDate(0, 0, 1)
	}
	return int(math.Round(totalSeconds / 60.0))
}

type statusSpan struct {
	at     time.Time
	status string
}

func parseFlexibleTime(raw string) (time.Time, bool) {
	if raw == "" {
		return time.Time{}, false
	}
	layouts := []string{
		time.RFC3339Nano,
		time.RFC3339,
		"2006-01-02 15:04:05Z07:00",
		"2006-01-02 15:04:05",
		"2006-01-02",
	}
	for _, layout := range layouts {
		if t, err := time.Parse(layout, raw); err == nil {
			return t, true
		}
	}
	return time.Time{}, false
}

// ComputeLedgerSLADuration computes exact active and blocked business minutes across a ledger history up to endRef.
// Statuses with sla_behavior == "paused" (e.g. BLOCKED) pause the active SLA clock and increment blockedMins.
func ComputeLedgerSLADuration(events []models.LedgerEvent, statusBehaviors map[string]string, endRef time.Time) (activeMins int, blockedMins int) {
	var spans []statusSpan
	for _, ev := range events {
		if ev.EventType != "created" && ev.EventType != "status_changed" {
			continue
		}
		if ev.ToValue == "" {
			continue
		}
		t, ok := parseFlexibleTime(ev.CreatedAt)
		if !ok {
			continue
		}
		spans = append(spans, statusSpan{at: t, status: ev.ToValue})
	}
	if len(spans) == 0 {
		return 0, 0
	}
	sort.SliceStable(spans, func(i, j int) bool {
		return spans[i].at.Before(spans[j].at)
	})

	for i := 0; i < len(spans); i++ {
		segStart := spans[i].at
		var segEnd time.Time
		if i+1 < len(spans) {
			segEnd = spans[i+1].at
		} else {
			segEnd = endRef
		}
		if !segEnd.After(segStart) {
			continue
		}
		behavior := statusBehaviors[spans[i].status]
		mins := BusinessMinutesBetween(segStart, segEnd)
		switch behavior {
		case "active", "review":
			activeMins += mins
		case "paused":
			blockedMins += mins
		}
	}
	return activeMins, blockedMins
}

// ComputeDayLedgerMinutes computes active and blocked business minutes on a single YYYY-MM-DD date in BRT.
func ComputeDayLedgerMinutes(events []models.LedgerEvent, fallbackStatus string, createdAtStr string, statusBehaviors map[string]string, targetDate string, nowRef time.Time) (activeMins int, blockedMins int, touchedOnDate bool) {
	dayParsed, err := time.ParseInLocation("2006-01-02", targetDate, brtLoc)
	if err != nil {
		return 0, 0, false
	}
	dayStart := time.Date(dayParsed.Year(), dayParsed.Month(), dayParsed.Day(), 0, 0, 0, 0, brtLoc)
	dayEnd := time.Date(dayParsed.Year(), dayParsed.Month(), dayParsed.Day(), 23, 59, 59, 0, brtLoc)
	winStart := time.Date(dayParsed.Year(), dayParsed.Month(), dayParsed.Day(), BusinessStartHour, 0, 0, 0, brtLoc)
	winEnd := time.Date(dayParsed.Year(), dayParsed.Month(), dayParsed.Day(), BusinessEndHour, 0, 0, 0, brtLoc)
	if !nowRef.IsZero() && nowRef.In(brtLoc).Before(winEnd) && nowRef.In(brtLoc).Format("2006-01-02") == targetDate {
		winEnd = nowRef.In(brtLoc)
	}

	var transitions []statusSpan
	for _, ev := range events {
		t, ok := parseFlexibleTime(ev.CreatedAt)
		if !ok {
			continue
		}
		tBRT := t.In(brtLoc)
		if !tBRT.Before(dayStart) && !tBRT.After(dayEnd) {
			touchedOnDate = true
		}
		if (ev.EventType == "created" || ev.EventType == "status_changed") && ev.ToValue != "" {
			transitions = append(transitions, statusSpan{at: tBRT, status: ev.ToValue})
		}
	}

	sort.SliceStable(transitions, func(i, j int) bool {
		return transitions[i].at.Before(transitions[j].at)
	})

	if len(transitions) == 0 {
		createdT, ok := parseFlexibleTime(createdAtStr)
		if ok && createdT.In(brtLoc).After(winEnd) {
			return 0, 0, touchedOnDate
		}
		segStart := winStart
		if ok && createdT.In(brtLoc).After(segStart) {
			segStart = createdT.In(brtLoc)
		}
		if !winEnd.After(segStart) {
			return 0, 0, touchedOnDate
		}
		mins := BusinessMinutesBetween(segStart, winEnd)
		switch statusBehaviors[fallbackStatus] {
		case "active", "review":
			return mins, 0, touchedOnDate
		case "paused":
			return 0, mins, touchedOnDate
		default:
			return 0, 0, touchedOnDate
		}
	}

	// Determine status at winStart
	var curStatus string
	curTime := winStart
	idx := 0
	for idx < len(transitions) && !transitions[idx].at.After(winStart) {
		curStatus = transitions[idx].status
		idx++
	}
	if curStatus == "" && idx < len(transitions) {
		// Ticket was first created after winStart
		if transitions[idx].at.After(winEnd) {
			return 0, 0, touchedOnDate
		}
		curTime = transitions[idx].at
		curStatus = transitions[idx].status
		idx++
	}

	for idx < len(transitions) {
		tr := transitions[idx]
		if tr.at.After(winEnd) {
			break
		}
		if tr.at.After(curTime) {
			mins := BusinessMinutesBetween(curTime, tr.at)
			switch statusBehaviors[curStatus] {
			case "active", "review":
				activeMins += mins
			case "paused":
				blockedMins += mins
			}
			curTime = tr.at
		}
		curStatus = tr.status
		idx++
	}

	if winEnd.After(curTime) && curStatus != "" {
		mins := BusinessMinutesBetween(curTime, winEnd)
		switch statusBehaviors[curStatus] {
		case "active", "review":
			activeMins += mins
		case "paused":
			blockedMins += mins
		}
	}

	return activeMins, blockedMins, touchedOnDate
}

// ProportionalDailyHours distributes daily active business minutes across tickets
// proportionally, capping total daily hours at maxDailyHours (default 8.0h/day).
func ProportionalDailyHours(rawMinutes map[string]int, maxDailyHours float64) map[string]float64 {
	if maxDailyHours <= 0 {
		maxDailyHours = DefaultDailyCap
	}
	out := make(map[string]float64, len(rawMinutes))
	if len(rawMinutes) == 0 {
		return out
	}

	keys := make([]string, 0, len(rawMinutes))
	totalMins := 0
	for k, mins := range rawMinutes {
		if mins > 0 {
			keys = append(keys, k)
			totalMins += mins
		} else {
			out[k] = 0
		}
	}
	if totalMins == 0 {
		return out
	}
	sort.Strings(keys)

	totalRawHours := float64(totalMins) / 60.0
	if totalRawHours <= maxDailyHours {
		for _, k := range keys {
			h := Round1(float64(rawMinutes[k]) / 60.0)
			if h < 0.5 && rawMinutes[k] > 0 {
				h = 0.5
			}
			out[k] = h
		}
		// Ensure rounding didn't push sum over cap
		sumH := 0.0
		maxK := keys[0]
		for _, k := range keys {
			sumH += out[k]
			if out[k] > out[maxK] {
				maxK = k
			}
		}
		if sumH > maxDailyHours {
			out[maxK] = Round1(out[maxK] - (sumH - maxDailyHours))
		}
		return out
	}

	// Scale proportionally to maxDailyHours
	sumScaled := 0.0
	maxK := keys[0]
	for _, k := range keys {
		share := (float64(rawMinutes[k]) / float64(totalMins)) * maxDailyHours
		rounded := Round1(share)
		if rounded < 0.1 {
			rounded = 0.1
		}
		out[k] = rounded
		sumScaled += rounded
		if rawMinutes[k] > rawMinutes[maxK] {
			maxK = k
		}
	}
	diff := Round1(maxDailyHours - sumScaled)
	if diff != 0 {
		adjusted := Round1(out[maxK] + diff)
		if adjusted >= 0.1 {
			out[maxK] = adjusted
		}
	}
	return out
}

// EvaluateSLAStatus classifies a ticket as "on_track", "at_risk", or "breached".
func EvaluateSLAStatus(activeMins int, slaTargetHours float64, statusBehavior string, dueDate string, refDate string) string {
	if slaTargetHours <= 0 {
		slaTargetHours = 24.0
	}
	targetMins := slaTargetHours * 60.0
	ratio := float64(activeMins) / targetMins

	if ratio > 1.0 {
		return "breached"
	}
	if statusBehavior != "completed" && dueDate != "" && refDate != "" && dueDate < refDate {
		return "breached"
	}
	if ratio >= 0.75 || statusBehavior == "paused" {
		return "at_risk"
	}
	return "on_track"
}

func statusBucket(behavior string) string {
	switch behavior {
	case "completed":
		return "done"
	case "active", "review", "paused":
		return "active"
	default:
		return "todo"
	}
}

func computePercentages(doneCount, activeCount, todoCount int) (int, int, int) {
	total := doneCount + activeCount + todoCount
	if total <= 0 {
		return 0, 0, 100
	}
	donePct := int(math.Floor(float64(doneCount) * 100.0 / float64(total)))
	activePct := int(math.Floor(float64(activeCount) * 100.0 / float64(total)))
	todoPct := int(math.Floor(float64(todoCount) * 100.0 / float64(total)))

	rem := 100 - (donePct + activePct + todoPct)
	type remEntry struct {
		idx  int
		frac float64
	}
	entries := []remEntry{
		{0, (float64(doneCount)*100.0/float64(total) - float64(donePct))},
		{1, (float64(activeCount)*100.0/float64(total) - float64(activePct))},
		{2, (float64(todoCount)*100.0/float64(total) - float64(todoPct))},
	}
	sort.SliceStable(entries, func(i, j int) bool {
		return entries[i].frac > entries[j].frac
	})
	for i := 0; i < rem; i++ {
		switch entries[i%3].idx {
		case 0:
			donePct++
		case 1:
			activePct++
		case 2:
			todoPct++
		}
	}
	return donePct, activePct, todoPct
}

// BuildTreeAndRollup wires parent/child relationships, enforces recursive N0 roll-up of
// allocated_hours (parents sum children; leaves equal direct_hours), computes tricolor
// progress_breakdown, and evaluates SLA statuses.
func BuildTreeAndRollup(rawItems []*models.WorkItem, statusBehaviors map[string]string, refDate string) (flat []*models.WorkItem, tree []*models.WorkItem, totalRollupHours float64) {
	if len(rawItems) == 0 {
		return []*models.WorkItem{}, []*models.WorkItem{}, 0
	}

	// Sort deterministically by lexorank then code
	sorted := make([]*models.WorkItem, len(rawItems))
	for i, it := range rawItems {
		cp := *it
		if cp.CustomValues == nil {
			cp.CustomValues = map[string]any{}
		}
		if cp.Dependencies == nil {
			cp.Dependencies = []string{}
		}
		cp.Children = []*models.WorkItem{}
		sorted[i] = &cp
	}
	sort.SliceStable(sorted, func(i, j int) bool {
		if sorted[i].Lexorank != sorted[j].Lexorank {
			return sorted[i].Lexorank < sorted[j].Lexorank
		}
		return sorted[i].Code < sorted[j].Code
	})

	byID := make(map[string]*models.WorkItem, len(sorted))
	for _, it := range sorted {
		byID[it.ID] = it
	}

	roots := make([]*models.WorkItem, 0)
	for _, it := range sorted {
		if it.ParentID != nil && *it.ParentID != "" && *it.ParentID != it.ID {
			if parent, ok := byID[*it.ParentID]; ok {
				it.ParentCode = parent.Code
				it.ParentTitle = parent.Title
				parent.Children = append(parent.Children, it)
				continue
			}
		}
		roots = append(roots, it)
	}

	visited := make(map[string]bool, len(sorted))
	var rollupDFS func(node *models.WorkItem, depth int) (doneLeaves, activeLeaves, todoLeaves int)
	rollupDFS = func(node *models.WorkItem, depth int) (int, int, int) {
		if visited[node.ID] {
			return 0, 0, 0
		}
		visited[node.ID] = true
		if depth > 2 {
			node.Level = 2
		} else {
			node.Level = depth
		}

		behavior := statusBehaviors[node.Status]
		node.SLAStatus = EvaluateSLAStatus(node.ActiveBusinessMins, node.SLATargetHours, behavior, node.DueDate, refDate)

		if len(node.Children) == 0 {
			node.AllocatedHours = Round1(node.DirectHours)
			b := statusBucket(behavior)
			switch b {
			case "done":
				node.ProgressBreakdown = models.ProgressBreakdown{DonePct: 100, ActivePct: 0, TodoPct: 0, ChildrenCount: 0}
				return 1, 0, 0
			case "active":
				node.ProgressBreakdown = models.ProgressBreakdown{DonePct: 0, ActivePct: 100, TodoPct: 0, ChildrenCount: 0}
				return 0, 1, 0
			default:
				node.ProgressBreakdown = models.ProgressBreakdown{DonePct: 0, ActivePct: 0, TodoPct: 100, ChildrenCount: 0}
				return 0, 0, 1
			}
		}

		sumHours := 0.0
		totalDone, totalActive, totalTodo := 0, 0, 0
		for _, ch := range node.Children {
			ch.ParentCode = node.Code
			ch.ParentTitle = node.Title
			d, a, t := rollupDFS(ch, depth+1)
			sumHours += ch.AllocatedHours
			totalDone += d
			totalActive += a
			totalTodo += t
		}
		node.AllocatedHours = Round1(sumHours)
		dp, ap, tp := computePercentages(totalDone, totalActive, totalTodo)
		node.ProgressBreakdown = models.ProgressBreakdown{
			DonePct:       dp,
			ActivePct:     ap,
			TodoPct:       tp,
			ChildrenCount: len(node.Children),
		}
		return totalDone, totalActive, totalTodo
	}

	totalHours := 0.0
	for _, r := range roots {
		rollupDFS(r, 0)
		totalHours += r.AllocatedHours
	}
	// Handle any disconnected cycle edge-cases safely
	for _, it := range sorted {
		if !visited[it.ID] {
			rollupDFS(it, 0)
			roots = append(roots, it)
			totalHours += it.AllocatedHours
		}
	}

	// Build flat list in hierarchical pre-order (with empty Children slice to avoid payload duplication)
	flatOut := make([]*models.WorkItem, 0, len(sorted))
	var flattenDFS func(node *models.WorkItem)
	flattenDFS = func(node *models.WorkItem) {
		flatCopy := *node
		flatCopy.Children = []*models.WorkItem{}
		flatOut = append(flatOut, &flatCopy)
		for _, ch := range node.Children {
			flattenDFS(ch)
		}
	}
	for _, r := range roots {
		flattenDFS(r)
	}

	return flatOut, roots, Round1(totalHours)
}

type GanttCascadeUpdate struct {
	ItemID    string `json:"item_id"`
	Code      string `json:"code"`
	StartDate string `json:"start_date"`
	DueDate   string `json:"due_date"`
}

// CascadeGanttDates deterministically shifts dependent items (Finish-to-Start) when rootID's dates move,
// preserving each dependent item's original duration in days and guarding against dependency cycles.
func CascadeGanttDates(items []*models.WorkItem, rootID, newStart, newDue string) []GanttCascadeUpdate {
	if len(items) == 0 || rootID == "" {
		return nil
	}
	byID := make(map[string]*models.WorkItem, len(items))
	byCode := make(map[string]*models.WorkItem, len(items))
	copies := make([]*models.WorkItem, len(items))
	for i, it := range items {
		cp := *it
		copies[i] = &cp
		byID[cp.ID] = &cp
		if cp.Code != "" {
			byCode[cp.Code] = &cp
		}
	}

	root, ok := byID[rootID]
	if !ok {
		root, ok = byCode[rootID]
	}
	if !ok {
		return nil
	}
	if newStart != "" {
		root.StartDate = newStart
	}
	if newDue != "" {
		root.DueDate = newDue
	}

	dependents := make(map[string][]*models.WorkItem)
	for _, it := range copies {
		for _, depRef := range it.Dependencies {
			if pred, exists := byID[depRef]; exists {
				dependents[pred.ID] = append(dependents[pred.ID], it)
			} else if pred, exists := byCode[depRef]; exists {
				dependents[pred.ID] = append(dependents[pred.ID], it)
			}
		}
	}

	parseDate := func(s string) (time.Time, bool) {
		if s == "" {
			return time.Time{}, false
		}
		t, err := time.Parse("2006-01-02", s)
		if err != nil {
			return time.Time{}, false
		}
		return t, true
	}

	updates := make([]GanttCascadeUpdate, 0)
	visited := map[string]bool{root.ID: true}
	queue := []*models.WorkItem{root}

	for len(queue) > 0 {
		pred := queue[0]
		queue = queue[1:]

		predEndStr := pred.DueDate
		if predEndStr == "" {
			predEndStr = pred.StartDate
		}
		predEnd, ok := parseDate(predEndStr)
		if !ok {
			continue
		}
		minStart := predEnd.AddDate(0, 0, 1)

		for _, dep := range dependents[pred.ID] {
			if visited[dep.ID] {
				continue
			}
			curStart, hasStart := parseDate(dep.StartDate)
			curDue, hasDue := parseDate(dep.DueDate)
			durDays := 1
			if hasStart && hasDue && !curDue.Before(curStart) {
				durDays = int(curDue.Sub(curStart).Hours() / 24)
			}

			if !hasStart || curStart.Before(minStart) {
				dep.StartDate = minStart.Format("2006-01-02")
				if hasDue || dep.DueDate == "" {
					dep.DueDate = minStart.AddDate(0, 0, durDays).Format("2006-01-02")
				}
				updates = append(updates, GanttCascadeUpdate{
					ItemID:    dep.ID,
					Code:      dep.Code,
					StartDate: dep.StartDate,
					DueDate:   dep.DueDate,
				})
				visited[dep.ID] = true
				queue = append(queue, dep)
			}
		}
	}

	return updates
}

