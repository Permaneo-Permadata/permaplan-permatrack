package sla

import (
	"fmt"
	"regexp"
	"sort"
	"strings"

	"github.com/permaneo/permaplan-api/internal/models"
)

var (
	reBacktickToken = regexp.MustCompile("`([^`\\r\\n]{2,80})`")
	rePathToken     = regexp.MustCompile(`(?i)\b(?:[a-z0-9_-]+/)+[a-z0-9_.-]+\b|\b[a-z][a-z0-9_-]*\.(?:sql|go|py|ts|tsx|js|jsx|json|yaml|yml|csv|xlsx|md|db|rs|toml|sh|tf|proto)\b`)
	reSnakeToken    = regexp.MustCompile(`(?i)\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b`)
)

const maxExtractedTouches = 8

func isActiveConflictStatus(status string) bool {
	switch strings.ToUpper(strings.TrimSpace(status)) {
	case "ANALISE", "DESENVOLVIMENTO", "TESTE", "HOMOLOGACAO":
		return true
	default:
		return false
	}
}

func cleanTouchToken(raw string) string {
	s := strings.TrimSpace(raw)
	s = strings.Trim(s, "`'\"()[]{}.,;:!?")
	s = strings.TrimSpace(s)
	if len(s) < 2 || len(s) > 80 {
		return ""
	}
	lower := strings.ToLower(s)
	if strings.HasPrefix(lower, "http://") || strings.HasPrefix(lower, "https://") {
		return ""
	}
	// Ignore pure numbers or date strings
	hasAlpha := false
	for _, r := range lower {
		if r >= 'a' && r <= 'z' {
			hasAlpha = true
			break
		}
	}
	if !hasAlpha {
		return ""
	}
	// Ignore common generic tokens that are not shared technical resources
	switch lower {
	case "on_track", "at_risk", "main_admin", "space_admin", "in_progress", "to_do":
		return ""
	}
	return lower
}

// ExtractTouches deterministically extracts up to 8 deduplicated technical resources
// (backtick tokens, file/API paths, dotted filenames, snake_case tables/models, or explicit custom_values["touches"]).
func ExtractTouches(title, description string, customValues map[string]any) []string {
	seen := make(map[string]bool, maxExtractedTouches)
	out := make([]string, 0, maxExtractedTouches)
	add := func(raw string) {
		if len(out) >= maxExtractedTouches {
			return
		}
		tok := cleanTouchToken(raw)
		if tok == "" || seen[tok] {
			return
		}
		seen[tok] = true
		out = append(out, tok)
	}

	// 1. Explicit custom_values["touches"] takes highest priority
	if customValues != nil {
		if rawTouches, ok := customValues["touches"]; ok && rawTouches != nil {
			switch v := rawTouches.(type) {
			case []string:
				for _, s := range v {
					add(s)
				}
			case []any:
				for _, item := range v {
					if s, ok := item.(string); ok {
						add(s)
					}
				}
			case string:
				for _, part := range strings.Split(v, ",") {
					add(part)
				}
			}
		}
	}

	// Combine title, description, and any string custom_values
	var textBuf strings.Builder
	textBuf.WriteString(title)
	textBuf.WriteByte('\n')
	textBuf.WriteString(description)
	if customValues != nil {
		keys := make([]string, 0, len(customValues))
		for k := range customValues {
			if k == "touches" {
				continue
			}
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			if s, ok := customValues[k].(string); ok && s != "" {
				textBuf.WriteByte('\n')
				textBuf.WriteString(s)
			}
		}
	}
	combined := textBuf.String()

	// 2. Backtick tokens (`mart_transacao`, `apps/api-go/handlers.go`, etc.)
	for _, m := range reBacktickToken.FindAllStringSubmatch(combined, -1) {
		if len(m) > 1 {
			add(m[1])
		}
	}

	// 3. Paths with `/` or technical file extensions
	for _, m := range rePathToken.FindAllString(combined, -1) {
		add(m)
	}

	// 4. Snake-case technical identifiers / tables (e.g., mart_transacao, permatrack_worklogs)
	for _, m := range reSnakeToken.FindAllString(combined, -1) {
		add(m)
	}

	if len(out) == 0 {
		return nil
	}
	return out
}

// DetectConflicts performs N0 deterministic conflict & assignee overload detection
// across active items (ANALISE, DESENVOLVIMENTO, TESTE, HOMOLOGACAO), populating
// item.Touches and item.Conflicts in-place.
func DetectConflicts(items []*models.WorkItem) (totalAlerts, resourceCollisions, assigneeOverloads int) {
	if len(items) == 0 {
		return 0, 0, 0
	}

	// Populate Touches for all items and collect active items
	activeItems := make([]*models.WorkItem, 0, len(items))
	for _, it := range items {
		if it == nil {
			continue
		}
		it.Conflicts = nil

		extracted := ExtractTouches(it.Title, it.Description, it.CustomValues)
		if len(it.Touches) > 0 {
			seen := make(map[string]bool, maxExtractedTouches)
			merged := make([]string, 0, maxExtractedTouches)
			for _, t := range it.Touches {
				c := cleanTouchToken(t)
				if c != "" && !seen[c] && len(merged) < maxExtractedTouches {
					seen[c] = true
					merged = append(merged, c)
				}
			}
			for _, t := range extracted {
				if !seen[t] && len(merged) < maxExtractedTouches {
					seen[t] = true
					merged = append(merged, t)
				}
			}
			it.Touches = merged
		} else {
			it.Touches = extracted
		}

		if isActiveConflictStatus(it.Status) {
			activeItems = append(activeItems, it)
		}
	}

	// a) Resource Collisions: 2+ distinct active items touching the same resource
	byResource := make(map[string][]*models.WorkItem)
	resourceOrder := make([]string, 0)
	for _, it := range activeItems {
		for _, res := range it.Touches {
			if _, exists := byResource[res]; !exists {
				resourceOrder = append(resourceOrder, res)
			}
			byResource[res] = append(byResource[res], it)
		}
	}
	sort.Strings(resourceOrder)

	for _, res := range resourceOrder {
		group := byResource[res]
		if len(group) < 2 {
			continue
		}
		// Deduplicate by item ID within the resource group
		unique := make([]*models.WorkItem, 0, len(group))
		seenID := make(map[string]bool, len(group))
		for _, it := range group {
			if !seenID[it.ID] {
				seenID[it.ID] = true
				unique = append(unique, it)
			}
		}
		if len(unique) < 2 {
			continue
		}
		for i, cur := range unique {
			for j, other := range unique {
				if i == j {
					continue
				}
				sev := "warning"
				if strings.EqualFold(cur.Status, "DESENVOLVIMENTO") && strings.EqualFold(other.Status, "DESENVOLVIMENTO") {
					sev = "critical"
				}
				otherCode := other.Code
				if otherCode == "" {
					otherCode = other.ID
				}
				cur.Conflicts = append(cur.Conflicts, models.ConflictAlert{
					Kind:        "resource_collision",
					Severity:    sev,
					RelatedCode: otherCode,
					Resource:    res,
					Message:     fmt.Sprintf("Aguardando %s: recurso compartilhado (%s)", otherCode, res),
				})
				resourceCollisions++
				totalAlerts++
			}
		}
	}

	// b) Assignee Overload: same assignee with > 3 active items in DESENVOLVIMENTO
	// OR sum of active estimated/allocated hours > 24h simultaneously
	byAssignee := make(map[string][]*models.WorkItem)
	assigneeOrder := make([]string, 0)
	for _, it := range activeItems {
		aid := strings.TrimSpace(it.AssigneeID)
		if aid == "" {
			continue
		}
		if _, exists := byAssignee[aid]; !exists {
			assigneeOrder = append(assigneeOrder, aid)
		}
		byAssignee[aid] = append(byAssignee[aid], it)
	}
	sort.Strings(assigneeOrder)

	for _, aid := range assigneeOrder {
		group := byAssignee[aid]
		devCount := 0
		sumHours := 0.0
		for _, it := range group {
			if strings.EqualFold(it.Status, "DESENVOLVIMENTO") {
				devCount++
			}
			h := it.EstimatedHours
			if it.AllocatedHours > h {
				h = it.AllocatedHours
			}
			sumHours += h
		}
		if devCount > 3 || sumHours > 24.0 {
			sev := "warning"
			if devCount > 3 || sumHours > 32.0 {
				sev = "critical"
			}
			msg := fmt.Sprintf("Sobrecarga de responsável: %d cards ativos simultâneos", len(group))
			for _, it := range group {
				it.Conflicts = append(it.Conflicts, models.ConflictAlert{
					Kind:     "assignee_overload",
					Severity: sev,
					Resource: it.AssigneeName,
					Message:  msg,
				})
				assigneeOverloads++
				totalAlerts++
			}
		}
	}

	return totalAlerts, resourceCollisions, assigneeOverloads
}

// SyncConflictsToTree copies computed Touches, Conflicts, and SpaceName from flat items into tree nodes.
func SyncConflictsToTree(flat []*models.WorkItem, tree []*models.WorkItem) {
	byID := make(map[string]*models.WorkItem, len(flat))
	for _, it := range flat {
		byID[it.ID] = it
	}
	var walk func(nodes []*models.WorkItem)
	walk = func(nodes []*models.WorkItem) {
		for _, n := range nodes {
			if src, ok := byID[n.ID]; ok {
				n.Touches = src.Touches
				n.Conflicts = src.Conflicts
				if src.SpaceName != "" {
					n.SpaceName = src.SpaceName
				}
			}
			walk(n.Children)
		}
	}
	walk(tree)
}
