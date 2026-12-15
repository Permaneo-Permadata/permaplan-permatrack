package handlers

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"

	"github.com/permaneo/permaplan-api/internal/db"
	"github.com/permaneo/permaplan-api/internal/models"
	"github.com/permaneo/permaplan-api/internal/sla"
	"github.com/permaneo/permaplan-api/internal/sse"
)

// ============================================================================
// F3 · Combined Board Multi-Espaço & por Grupo (GET /api/spaces/combined/items)
// ============================================================================

type combinedSpaceSummary struct {
	Key    string `json:"key"`
	Name   string `json:"name"`
	MyRole string `json:"my_role"`
}

type combinedGroupSummary struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

func (a *API) handleListPublicGroups(w http.ResponseWriter, r *http.Request) {
	groups, err := a.store.ListOrgGroups(r.Context())
	if err != nil {
		mapStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"groups": groups})
}

func (a *API) handleCombinedBoardItems(w http.ResponseWriter, r *http.Request) {
	actor := currentUser(r)
	q := r.URL.Query()

	allowedSpaces, err := a.store.ListSpacesForUser(r.Context(), actor)
	if err != nil {
		mapStoreError(w, err)
		return
	}

	allowedByKey := make(map[string]models.Space, len(allowedSpaces))
	for _, sp := range allowedSpaces {
		allowedByKey[strings.ToUpper(strings.TrimSpace(sp.Key))] = sp
	}

	rawSpaceKeys := strings.TrimSpace(q.Get("space_keys"))
	selectedSpaces := make([]models.Space, 0, len(allowedSpaces))
	if rawSpaceKeys != "" {
		requested := make([]string, 0)
		seenReq := make(map[string]bool)
		for _, part := range strings.Split(rawSpaceKeys, ",") {
			k := strings.ToUpper(strings.TrimSpace(part))
			if k != "" && !seenReq[k] {
				seenReq[k] = true
				requested = append(requested, k)
			}
		}
		for _, k := range requested {
			if sp, ok := allowedByKey[k]; ok {
				selectedSpaces = append(selectedSpaces, sp)
			}
		}
		// Zero-Trust: if the user explicitly requested spaces and has access to none of them, return 403
		if len(requested) > 0 && len(selectedSpaces) == 0 {
			writeJSON(w, http.StatusForbidden, map[string]any{
				"ok":    false,
				"code":  "FORBIDDEN",
				"error": "Acesso negado (403): nenhum dos espaços solicitados em space_keys está autorizado para este usuário",
			})
			return
		}
	} else {
		selectedSpaces = allowedSpaces
	}

	var groupApplied *combinedGroupSummary
	groupMemberIDs := map[string]bool{}
	groupAreas := map[string]bool{}
	if groupID := strings.TrimSpace(q.Get("group_id")); groupID != "" {
		grp, gErr := a.store.GetOrgGroupByID(r.Context(), groupID)
		if gErr != nil {
			mapStoreError(w, gErr)
			return
		}
		groupApplied = &combinedGroupSummary{ID: grp.ID, Name: grp.Name}
		for _, m := range grp.Members {
			if m.UserID != "" {
				groupMemberIDs[m.UserID] = true
			}
			if ar := strings.ToLower(strings.TrimSpace(m.Area)); ar != "" {
				groupAreas[ar] = true
			}
		}
		for ar := range grp.AreaBreakdown {
			if clean := strings.ToLower(strings.TrimSpace(ar)); clean != "" {
				groupAreas[clean] = true
			}
		}
	}

	now := a.nowFn()
	search := strings.TrimSpace(q.Get("search"))
	assigneeID := strings.TrimSpace(q.Get("assignee_id"))
	status := strings.TrimSpace(q.Get("status"))
	area := strings.TrimSpace(q.Get("area"))

	spacesIncluded := make([]combinedSpaceSummary, 0, len(selectedSpaces))
	combinedFlat := make([]*models.WorkItem, 0, 32)

	for _, sp := range selectedSpaces {
		spacesIncluded = append(spacesIncluded, combinedSpaceSummary{
			Key:    sp.Key,
			Name:   sp.Name,
			MyRole: sp.MyRole,
		})
		flat, _, _, _, lErr := a.store.ListSpaceItems(r.Context(), sp.Key, search, assigneeID, status, area, now)
		if lErr != nil {
			continue
		}
		for _, it := range flat {
			it.SpaceName = sp.Name
			if groupApplied != nil {
				matchesMember := it.AssigneeID != "" && groupMemberIDs[it.AssigneeID]
				matchesArea := it.Area != "" && groupAreas[strings.ToLower(strings.TrimSpace(it.Area))]
				if !matchesMember && !matchesArea {
					continue
				}
			}
			combinedFlat = append(combinedFlat, it)
		}
	}

	totalAlerts, resCollisions, overloadAlerts := sla.DetectConflicts(combinedFlat)

	writeJSON(w, http.StatusOK, map[string]any{
		"spaces_included": spacesIncluded,
		"group_applied":   groupApplied,
		"items":           combinedFlat,
		"flat":            combinedFlat,
		"conflicts_summary": models.ConflictsSummary{
			TotalAlerts:        totalAlerts,
			ResourceCollisions: resCollisions,
			AssigneeOverloads:  overloadAlerts,
		},
	})
}

// ============================================================================
// F1 · Copiloto Agêntico Apply Actions (POST /api/copilot/apply-actions)
// ============================================================================

func (a *API) resolveUserIDByNameOrID(ctx context.Context, userID, userName string) string {
	uid := strings.TrimSpace(userID)
	if uid != "" {
		if u, err := a.store.GetUserByID(ctx, uid); err == nil && u != nil {
			return u.ID
		}
	}
	name := strings.TrimSpace(userName)
	if name == "" {
		return ""
	}
	users, err := a.store.ListUsers(ctx, true)
	if err != nil {
		return ""
	}
	for _, u := range users {
		if strings.EqualFold(u.Name, name) || strings.EqualFold(u.Email, name) {
			return u.ID
		}
	}
	nameLower := strings.ToLower(name)
	for _, u := range users {
		if strings.Contains(strings.ToLower(u.Name), nameLower) {
			return u.ID
		}
	}
	return ""
}

func (a *API) handleCopilotApplyActions(w http.ResponseWriter, r *http.Request) {
	actor := currentUser(r)
	var req struct {
		SpaceKey string                  `json:"space_key"`
		Actions  []models.ProposedAction `json:"actions"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "JSON inválido"})
		return
	}
	if len(req.Actions) == 0 {
		writeJSON(w, http.StatusUnprocessableEntity, map[string]any{"ok": false, "error": "Nenhuma ação informada em 'actions'"})
		return
	}

	// Pre-flight Zero-Trust validation on EVERY action before mutating anything
	resolvedSpaces := make([]string, len(req.Actions))
	resolvedItemIDs := make([]string, len(req.Actions))
	for i, act := range req.Actions {
		switch act.ActionType {
		case "create_item", "move_status", "assign_user":
		default:
			writeJSON(w, http.StatusUnprocessableEntity, map[string]any{
				"ok":    false,
				"error": fmt.Sprintf("action_type inválido na ação %d: '%s'", i, act.ActionType),
			})
			return
		}

		sk := strings.ToUpper(strings.TrimSpace(act.SpaceKey))
		if sk == "" {
			sk = strings.ToUpper(strings.TrimSpace(req.SpaceKey))
		}
		if (act.ActionType == "move_status" || act.ActionType == "assign_user") && strings.TrimSpace(act.ItemCode) != "" {
			if realID, itemSpace, err := a.store.ResolveSpaceForItem(r.Context(), strings.TrimSpace(act.ItemCode)); err == nil {
				resolvedItemIDs[i] = realID
				sk = itemSpace
			} else if sk == "" {
				mapStoreError(w, err)
				return
			}
		}
		if sk == "" {
			writeJSON(w, http.StatusUnprocessableEntity, map[string]any{
				"ok":    false,
				"error": fmt.Sprintf("space_key obrigatório na ação '%s'", act.ID),
			})
			return
		}

		myRole, rank, roleErr := a.effectiveSpaceRole(r.Context(), actor, sk)
		if roleErr != nil {
			mapStoreError(w, roleErr)
			return
		}
		if rank < spaceRoleRank("user") {
			writeJSON(w, http.StatusForbidden, map[string]any{
				"ok":                  false,
				"code":                "FORBIDDEN",
				"error":               fmt.Sprintf("Acesso negado ao espaço '%s' (403): requer permissão 'user+' para aplicar ações do Copiloto", sk),
				"required_space_role": "user",
				"current_space_role":  myRole,
			})
			return
		}
		resolvedSpaces[i] = sk
	}

	now := a.nowFn()
	todayBRT := now.In(sla.BRTLocation()).Format("2006-01-02")
	refToID := make(map[string]string, len(req.Actions))
	createdItems := make([]*models.WorkItem, 0)
	updatedItems := make([]*models.WorkItem, 0)

	for i, act := range req.Actions {
		sk := resolvedSpaces[i]
		switch act.ActionType {
		case "create_item":
			var parentPtr *string
			if pr := strings.TrimSpace(act.ParentRef); pr != "" {
				if realPID, ok := refToID[pr]; ok {
					pid := realPID
					parentPtr = &pid
				} else {
					pid := pr
					parentPtr = &pid
				}
			}
			itemType := strings.TrimSpace(act.ItemType)
			if itemType == "" {
				if parentPtr == nil {
					itemType = "Task"
				} else {
					itemType = "Task"
				}
			}
			status := strings.TrimSpace(act.Status)
			if status == "" {
				status = "BACKLOG"
			}
			priority := strings.TrimSpace(act.Priority)
			if priority == "" {
				priority = "medium"
			}
			assigneeID := a.resolveUserIDByNameOrID(r.Context(), act.AssigneeID, act.AssigneeName)
			note := strings.TrimSpace(act.Reason)
			if status == "BLOCKED" && note == "" {
				note = "Criado via Copiloto Agêntico"
			}

			created, err := a.store.CreateWorkItem(r.Context(), actor, sk, db.CreateItemParams{
				ParentID:       parentPtr,
				ItemType:       itemType,
				Title:          strings.TrimSpace(act.Title),
				Description:    strings.TrimSpace(act.Description),
				Area:           strings.TrimSpace(act.Area),
				AssigneeID:     assigneeID,
				Status:         status,
				Priority:       priority,
				StartDate:      todayBRT,
				DueDate:        strings.TrimSpace(act.DueDate),
				EstimatedHours: act.EstimatedHours,
				Note:           note,
				BlockedReason:  note,
			}, now)
			if err != nil {
				mapStoreError(w, err)
				return
			}
			if act.ID != "" {
				refToID[act.ID] = created.ID
			}
			refToID[created.Code] = created.ID
			createdItems = append(createdItems, created)
			a.hub.Broadcast(sse.Event{
				Type:     "item_updated",
				SpaceKey: created.SpaceKey,
				ItemID:   created.ID,
			})

		case "move_status":
			targetRef := resolvedItemIDs[i]
			if targetRef == "" {
				if mapped, ok := refToID[strings.TrimSpace(act.ItemCode)]; ok {
					targetRef = mapped
				} else {
					targetRef = strings.TrimSpace(act.ItemCode)
				}
			}
			st := strings.TrimSpace(act.Status)
			note := strings.TrimSpace(act.Reason)
			if strings.EqualFold(st, "BLOCKED") && note == "" {
				note = "Bloqueado via Copiloto Agêntico"
			}
			var notePtr *string
			if note != "" {
				notePtr = &note
			}
			updated, err := a.store.UpdateWorkItem(r.Context(), actor, targetRef, db.UpdateItemParams{
				Status:        &st,
				Note:          notePtr,
				BlockedReason: notePtr,
			}, now)
			if err != nil {
				mapStoreError(w, err)
				return
			}
			updatedItems = append(updatedItems, updated)
			a.hub.Broadcast(sse.Event{
				Type:     "item_updated",
				SpaceKey: updated.SpaceKey,
				ItemID:   updated.ID,
			})

		case "assign_user":
			targetRef := resolvedItemIDs[i]
			if targetRef == "" {
				if mapped, ok := refToID[strings.TrimSpace(act.ItemCode)]; ok {
					targetRef = mapped
				} else {
					targetRef = strings.TrimSpace(act.ItemCode)
				}
			}
			aid := a.resolveUserIDByNameOrID(r.Context(), act.AssigneeID, act.AssigneeName)
			if aid == "" {
				writeJSON(w, http.StatusUnprocessableEntity, map[string]any{
					"ok":    false,
					"error": fmt.Sprintf("Responsável não encontrado na ação '%s'", act.ID),
				})
				return
			}
			updated, err := a.store.UpdateWorkItem(r.Context(), actor, targetRef, db.UpdateItemParams{
				AssigneeID: &aid,
			}, now)
			if err != nil {
				mapStoreError(w, err)
				return
			}
			updatedItems = append(updatedItems, updated)
			a.hub.Broadcast(sse.Event{
				Type:     "item_updated",
				SpaceKey: updated.SpaceKey,
				ItemID:   updated.ID,
			})
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":            true,
		"applied_count": len(createdItems) + len(updatedItems),
		"created_items": createdItems,
		"updated_items": updatedItems,
	})
}

// ============================================================================
// F2 · Planner IA de Card + Definition of Done
// ============================================================================

func (a *API) handlePlanCard(w http.ResponseWriter, r *http.Request) {
	itemID := r.PathValue("itemId")
	realID, _, _, ok := a.checkItemSpaceAccess(w, r, itemID, "user")
	if !ok {
		return
	}

	item, _, _, subtasks, err := a.store.GetItemDetail(r.Context(), realID, a.nowFn())
	if err != nil {
		mapStoreError(w, err)
		return
	}

	orgAreas, _ := a.store.ListOrgAreas(r.Context())
	areaNames := make([]string, 0, len(orgAreas))
	for _, ar := range orgAreas {
		areaNames = append(areaNames, ar.Name)
	}

	plan := a.ia.PlanCard(r.Context(), item, subtasks, areaNames)
	writeJSON(w, http.StatusOK, plan)
}

func (a *API) handleApplyCardPlan(w http.ResponseWriter, r *http.Request) {
	actor := currentUser(r)
	itemID := r.PathValue("itemId")
	realID, spaceKey, _, ok := a.checkItemSpaceAccess(w, r, itemID, "user")
	if !ok {
		return
	}

	var req struct {
		RefinedDescription string                    `json:"refined_description"`
		AcceptanceCriteria []string                  `json:"acceptance_criteria"`
		SuggestedTouches   []string                  `json:"suggested_touches"`
		Subtasks           []models.SuggestedSubtask `json:"subtasks"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "JSON inválido"})
		return
	}

	now := a.nowFn()
	item, _, _, _, err := a.store.GetItemDetail(r.Context(), realID, now)
	if err != nil {
		mapStoreError(w, err)
		return
	}

	var descBuilder strings.Builder
	baseDesc := strings.TrimSpace(req.RefinedDescription)
	if baseDesc == "" {
		baseDesc = strings.TrimSpace(item.Description)
	}
	descBuilder.WriteString(baseDesc)

	if len(req.AcceptanceCriteria) > 0 {
		if descBuilder.Len() > 0 {
			descBuilder.WriteString("\n\n")
		}
		descBuilder.WriteString("### Definition of Done\n")
		for _, ac := range req.AcceptanceCriteria {
			clean := strings.TrimSpace(ac)
			if clean == "" {
				continue
			}
			clean = strings.TrimPrefix(clean, "- [ ] ")
			clean = strings.TrimPrefix(clean, "- ")
			descBuilder.WriteString("- [ ] ")
			descBuilder.WriteString(clean)
			descBuilder.WriteByte('\n')
		}
	}

	cleanTouches := make([]string, 0, len(req.SuggestedTouches))
	for _, t := range req.SuggestedTouches {
		if ct := strings.TrimSpace(t); ct != "" {
			cleanTouches = append(cleanTouches, ct)
		}
	}
	if len(cleanTouches) > 0 {
		if descBuilder.Len() > 0 {
			descBuilder.WriteString("\n\n")
		}
		descBuilder.WriteString("### Recursos Tocados (`Touches`)\n")
		for _, t := range cleanTouches {
			descBuilder.WriteString("- `")
			descBuilder.WriteString(t)
			descBuilder.WriteString("`\n")
		}
	}

	finalDesc := strings.TrimSpace(descBuilder.String())
	updateParams := db.UpdateItemParams{
		Description: &finalDesc,
	}
	if len(cleanTouches) > 0 {
		updateParams.CustomValues = map[string]any{
			"touches": cleanTouches,
		}
	}

	if _, err := a.store.UpdateWorkItem(r.Context(), actor, realID, updateParams, now); err != nil {
		mapStoreError(w, err)
		return
	}

	createdSubtasks := make([]*models.WorkItem, 0, len(req.Subtasks))
	todayBRT := now.In(sla.BRTLocation()).Format("2006-01-02")
	parentForSubtasks := realID
	if item.Level >= 2 && item.ParentID != nil && *item.ParentID != "" {
		parentForSubtasks = *item.ParentID
	}

	for _, st := range req.Subtasks {
		title := strings.TrimSpace(st.Title)
		if title == "" {
			continue
		}
		itemType := strings.TrimSpace(st.ItemType)
		if itemType == "" || itemType == "Epic" {
			itemType = "Sub-task"
		}
		prio := strings.TrimSpace(st.Priority)
		if prio == "" {
			prio = "medium"
		}
		area := strings.TrimSpace(st.Area)
		if area == "" {
			area = item.Area
		}
		pid := parentForSubtasks
		created, cErr := a.store.CreateWorkItem(r.Context(), actor, spaceKey, db.CreateItemParams{
			ParentID:       &pid,
			ItemType:       itemType,
			Title:          title,
			Description:    fmt.Sprintf("Subtarefa gerada pelo Planner IA para %s.", item.Code),
			Area:           area,
			AssigneeID:     item.AssigneeID,
			Status:         "BACKLOG",
			Priority:       prio,
			StartDate:      todayBRT,
			EstimatedHours: st.EstimatedHours,
		}, now)
		if cErr != nil {
			mapStoreError(w, cErr)
			return
		}
		createdSubtasks = append(createdSubtasks, created)
	}

	refreshed, _, _, _, err := a.store.GetItemDetail(r.Context(), realID, now)
	if err != nil {
		mapStoreError(w, err)
		return
	}
	refreshed.Touches = sla.ExtractTouches(refreshed.Title, refreshed.Description, refreshed.CustomValues)

	a.hub.Broadcast(sse.Event{
		Type:     "item_updated",
		SpaceKey: spaceKey,
		ItemID:   realID,
	})

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":               true,
		"item":             refreshed,
		"created_subtasks": createdSubtasks,
	})
}

// ============================================================================
// F5 · Webhook & Simulador PR / Agent Run (POST /api/webhooks/agent-run)
// ============================================================================

func (a *API) resolveFallbackActor(ctx context.Context, preferredUserID string) (*models.User, error) {
	if strings.TrimSpace(preferredUserID) != "" {
		if u, err := a.store.GetUserByID(ctx, preferredUserID); err == nil && u != nil && u.Active {
			return u, nil
		}
	}
	if u, err := a.store.GetUserByID(ctx, a.defaultDevUserID); err == nil && u != nil && u.Active {
		return u, nil
	}
	users, err := a.store.ListUsers(ctx, true)
	if err != nil || len(users) == 0 {
		return nil, fmt.Errorf("nenhum usuário ativo encontrado para registrar o evento de webhook")
	}
	return &users[0], nil
}

func (a *API) handleAgentRunWebhook(w http.ResponseWriter, r *http.Request) {
	var req models.AgentRunWebhookRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "JSON inválido"})
		return
	}

	lookup := strings.TrimSpace(req.ItemID)
	if lookup == "" {
		lookup = strings.TrimSpace(req.ItemCode)
	}
	if lookup == "" {
		writeJSON(w, http.StatusUnprocessableEntity, map[string]any{"ok": false, "error": "item_id ou item_code é obrigatório"})
		return
	}

	var targetStatus string
	switch strings.ToLower(strings.TrimSpace(req.EventType)) {
	case "pr_opened":
		targetStatus = "HOMOLOGACAO"
	case "pr_merged", "agent_completed":
		targetStatus = "DONE"
	case "agent_failed":
		targetStatus = "BLOCKED"
	default:
		writeJSON(w, http.StatusUnprocessableEntity, map[string]any{
			"ok":    false,
			"error": fmt.Sprintf("event_type inválido '%s' (use pr_opened, pr_merged, agent_completed ou agent_failed)", req.EventType),
		})
		return
	}

	// Authenticate via X-Webhook-Token OR signed-in session (with user+ space access)
	authenticatedViaToken := false
	var actor *models.User
	hdrToken := strings.TrimSpace(r.Header.Get("X-Webhook-Token"))
	if hdrToken != "" {
		expected := a.getWebhookToken()
		if expected == "" || subtle.ConstantTimeCompare([]byte(hdrToken), []byte(expected)) != 1 {
			writeJSON(w, http.StatusUnauthorized, map[string]any{
				"ok":    false,
				"error": "X-Webhook-Token inválido ou não configurado",
			})
			return
		}
		authenticatedViaToken = true
	} else {
		u, err := a.authenticateRequest(r)
		if err != nil || u == nil {
			writeJSON(w, http.StatusUnauthorized, map[string]any{
				"ok":    false,
				"error": "Não autenticado: forneça sessão válida ou X-Webhook-Token",
			})
			return
		}
		actor = u
	}

	realID, spaceKey, err := a.store.ResolveSpaceForItem(r.Context(), lookup)
	if err != nil {
		mapStoreError(w, err)
		return
	}

	if !authenticatedViaToken {
		myRole, rank, roleErr := a.effectiveSpaceRole(r.Context(), actor, spaceKey)
		if roleErr != nil {
			mapStoreError(w, roleErr)
			return
		}
		if rank < spaceRoleRank("user") {
			writeJSON(w, http.StatusForbidden, map[string]any{
				"ok":                  false,
				"code":                "FORBIDDEN",
				"error":               fmt.Sprintf("Acesso negado ao espaço '%s' (403): requer permissão 'user+'", spaceKey),
				"required_space_role": "user",
				"current_space_role":  myRole,
			})
			return
		}
	}

	now := a.nowFn()
	existingItem, _, _, _, err := a.store.GetItemDetail(r.Context(), realID, now)
	if err != nil {
		mapStoreError(w, err)
		return
	}
	prevStatus := existingItem.Status

	if actor == nil {
		resolvedActor, aErr := a.resolveFallbackActor(r.Context(), existingItem.AssigneeID)
		if aErr != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": aErr.Error()})
			return
		}
		actor = resolvedActor
	}

	summary := strings.TrimSpace(req.Summary)
	if summary == "" {
		summary = fmt.Sprintf("Evento %s recebido do agente %s", req.EventType, req.AgentName)
	}
	updateParams := db.UpdateItemParams{
		Status: &targetStatus,
		Note:   &summary,
	}
	if targetStatus == "BLOCKED" {
		updateParams.BlockedReason = &summary
	}

	updatedItem, err := a.store.UpdateWorkItem(r.Context(), actor, realID, updateParams, now)
	if err != nil {
		mapStoreError(w, err)
		return
	}

	agentName := strings.TrimSpace(req.AgentName)
	if agentName == "" {
		agentName = "antigravity-coder"
	}
	commits := req.Commits
	if commits == nil {
		commits = []string{}
	}
	ledgerPayload := map[string]any{
		"event_type":    req.EventType,
		"agent_name":    agentName,
		"branch":        strings.TrimSpace(req.Branch),
		"pr_url":        strings.TrimSpace(req.PRURL),
		"commits":       commits,
		"tokens_in":     req.TokensIn,
		"tokens_out":    req.TokensOut,
		"cost_usd":      req.CostUSD,
		"duration_mins": req.DurationMins,
		"summary":       summary,
	}
	ledgerID, err := a.store.AppendLedgerEvent(
		r.Context(),
		spaceKey,
		realID,
		actor.ID,
		"agent_run",
		"status",
		prevStatus,
		targetStatus,
		summary,
		ledgerPayload,
		now,
	)
	if err != nil {
		mapStoreError(w, err)
		return
	}

	// Build factual PermaTrack draft worklog for today (BRT)
	workDate := now.In(sla.BRTLocation()).Format("2006-01-02")
	assigneeID := strings.TrimSpace(updatedItem.AssigneeID)
	if assigneeID == "" {
		assigneeID = actor.ID
	}
	allocHours := sla.Round1(float64(req.DurationMins) / 60.0)
	if allocHours < 0.5 {
		allocHours = 0.5
	}
	activeMins := req.DurationMins
	if activeMins < 30 {
		activeMins = 30
	}

	var justBuilder strings.Builder
	fmt.Fprintf(&justBuilder, "[Agent Run • %s • %s] %s (%s): %s.",
		agentName, req.EventType, updatedItem.Code, updatedItem.Title, summary)
	if b := strings.TrimSpace(req.Branch); b != "" {
		fmt.Fprintf(&justBuilder, " Branch: %s.", b)
	}
	if p := strings.TrimSpace(req.PRURL); p != "" {
		fmt.Fprintf(&justBuilder, " PR: %s.", p)
	}
	if len(commits) > 0 {
		fmt.Fprintf(&justBuilder, " Commits (%d): %s.", len(commits), strings.Join(commits, " | "))
	}
	if req.TokensIn > 0 || req.TokensOut > 0 || req.CostUSD > 0 {
		fmt.Fprintf(&justBuilder, " Telemetria IA: %d tokens in / %d tokens out (custo US$ %.4f).", req.TokensIn, req.TokensOut, req.CostUSD)
	}
	factualJust := justBuilder.String()

	savedList, err := a.store.UpsertDraftWorklogs(r.Context(), []models.Worklog{
		{
			SpaceKey:            updatedItem.SpaceKey,
			ItemID:              updatedItem.ID,
			AssigneeID:          assigneeID,
			WorkDate:            workDate,
			ActiveBusinessMins:  activeMins,
			BlockedBusinessMins: 0,
			SuggestedHours:      allocHours,
			AllocatedHours:      allocHours,
			SLAStatus:           updatedItem.SLAStatus,
			AIJustification:     factualJust,
			FinalJustification:  factualJust,
			ApprovalStatus:      "draft",
		},
	}, now)
	if err != nil {
		mapStoreError(w, err)
		return
	}

	var savedWorklog *models.Worklog
	if len(savedList) > 0 {
		wl := savedList[0]
		savedWorklog = &wl
	}

	a.hub.Broadcast(sse.Event{
		Type:     "item_updated",
		SpaceKey: updatedItem.SpaceKey,
		ItemID:   updatedItem.ID,
	})
	if savedWorklog != nil {
		a.hub.Broadcast(sse.Event{
			Type:      "worklog_updated",
			SpaceKey:  savedWorklog.SpaceKey,
			WorklogID: savedWorklog.ID,
			ItemID:    savedWorklog.ItemID,
		})
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":              true,
		"item":            updatedItem,
		"worklog":         savedWorklog,
		"ledger_event_id": ledgerID,
	})
}

// ============================================================================
// F6 · FinOps Status & Config (GET /api/finops/status, PATCH /api/finops/config)
// ============================================================================

func (a *API) handleFinOpsStatus(w http.ResponseWriter, r *http.Request) {
	st := a.ia.GetFinOpsStatus(r.Context())
	st.OIDCJWKSEnabled = true
	st.OriginGuardEnabled = true
	st.SandboxMode = false
	writeJSON(w, http.StatusOK, st)
}

func (a *API) handleUpdateFinOpsConfig(w http.ResponseWriter, r *http.Request) {
	var req struct {
		MaxCostUSD24h *float64 `json:"max_cost_usd_24h"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "JSON inválido"})
		return
	}
	if req.MaxCostUSD24h == nil || *req.MaxCostUSD24h < 0 {
		writeJSON(w, http.StatusUnprocessableEntity, map[string]any{
			"ok":    false,
			"error": "max_cost_usd_24h deve ser um número >= 0",
		})
		return
	}
	st, err := a.ia.UpdateFinOpsConfig(r.Context(), *req.MaxCostUSD24h)
	if err != nil {
		writeJSON(w, http.StatusUnprocessableEntity, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	st.OIDCJWKSEnabled = true
	st.OriginGuardEnabled = true
	st.SandboxMode = false
	writeEnvelope(w, http.StatusOK, st, "finops", map[string]any{"ok": true})
}
