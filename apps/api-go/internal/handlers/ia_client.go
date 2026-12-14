package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/permaneo/permaplan-api/internal/db"
	"github.com/permaneo/permaplan-api/internal/models"
)

type IAClient struct {
	baseURL    string
	httpClient *http.Client
}

func NewIAClient(baseURL string) *IAClient {
	baseURL = strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if baseURL == "" {
		baseURL = "http://127.0.0.1:8090"
	}
	return &IAClient{
		baseURL: baseURL,
		httpClient: &http.Client{
			Timeout: 4 * time.Second,
		},
	}
}

type CopilotResponse struct {
	AnswerMarkdown string   `json:"answer_markdown"`
	CitedCodes     []string `json:"cited_codes"`
	Model          string   `json:"model"`
	LatencyMs      int64    `json:"latency_ms"`
}

func (c *IAClient) JustifyWorklog(ctx context.Context, cand db.WorklogCandidate, assignee *models.User, targetDate string) (string, string) {
	reqCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()

	assigneeName := cand.Item.AssigneeName
	if assignee != nil && assignee.Name != "" {
		assigneeName = assignee.Name
	}

	payload := map[string]any{
		"space_key":             cand.Item.SpaceKey,
		"item_id":               cand.Item.ID,
		"work_item_code":        cand.Item.Code,
		"item_code":             cand.Item.Code,
		"code":                  cand.Item.Code,
		"work_item_title":       cand.Item.Title,
		"title":                 cand.Item.Title,
		"item_title":            cand.Item.Title,
		"epic_code":             cand.Item.ParentCode,
		"assignee_id":           cand.Item.AssigneeID,
		"assignee_name":         assigneeName,
		"target_date":           targetDate,
		"work_date":             targetDate,
		"allocated_hours":       cand.SuggestedHours,
		"suggested_hours":       cand.SuggestedHours,
		"active_business_mins":  cand.ActiveBusinessMins,
		"blocked_business_mins": cand.BlockedBusinessMins,
		"sla_target_hours":      cand.Item.SLATargetHours,
		"sla_status":            cand.Item.SLAStatus,
		"blocked_reason":        cand.Item.BlockedReason,
		"ledger_notes":          cand.LedgerEvents,
		"ledger_events":         cand.LedgerEvents,
		"events":                cand.LedgerEvents,
		"comments":              cand.Comments,
	}

	rawBody, err := json.Marshal(payload)
	if err == nil {
		req, reqErr := http.NewRequestWithContext(reqCtx, http.MethodPost, c.baseURL+"/v1/justify-worklog", bytes.NewReader(rawBody))
		if reqErr == nil {
			req.Header.Set("Content-Type", "application/json")
			resp, doErr := c.httpClient.Do(req)
			if doErr == nil {
				defer resp.Body.Close()
				if resp.StatusCode >= 200 && resp.StatusCode < 300 {
					var resMap map[string]any
					if json.NewDecoder(resp.Body).Decode(&resMap) == nil {
						for _, key := range []string{"justification", "ai_justification", "text", "markdown", "summary"} {
							if v, ok := resMap[key].(string); ok && strings.TrimSpace(v) != "" {
								return strings.TrimSpace(v), "ia-permatrack"
							}
						}
					}
				}
			}
		}
	}

	return buildDeterministicWorklogJustification(cand, targetDate), "n0-deterministic-fallback"
}

func buildDeterministicWorklogJustification(cand db.WorklogCandidate, targetDate string) string {
	var b strings.Builder
	fmt.Fprintf(&b, "[Motor N0 Auditado • %s] Ticket %s (%s): %.1fh alocadas via rateio proporcional (%d min úteis ativos na janela 09h-18h BRT).",
		targetDate, cand.Item.Code, cand.Item.Title, cand.SuggestedHours, cand.ActiveBusinessMins)

	if cand.BlockedBusinessMins > 0 {
		reason := cand.Item.BlockedReason
		if reason == "" {
			reason = "impedimento operacional registrado no ledger"
		}
		fmt.Fprintf(&b, " Relógio SLA pausado por %d min úteis em BLOCKED (%s).", cand.BlockedBusinessMins, reason)
	}

	switch cand.Item.SLAStatus {
	case "breached":
		fmt.Fprintf(&b, " Atenção SLA: meta de %.1fh excedida (status: breached).", cand.Item.SLATargetHours)
	case "at_risk":
		fmt.Fprintf(&b, " Alerta SLA: consumo próximo do limite de %.1fh (status: at_risk).", cand.Item.SLATargetHours)
	default:
		fmt.Fprintf(&b, " SLA dentro da meta de %.1fh (status: on_track).", cand.Item.SLATargetHours)
	}

	for _, ev := range cand.LedgerEvents {
		if ev.Note != "" {
			fmt.Fprintf(&b, " Evidência Ledger: %s.", ev.Note)
			break
		}
	}
	return b.String()
}

func (c *IAClient) CopilotAsk(ctx context.Context, spaceKey, question string, flatItems []*models.WorkItem, overview *models.OverviewResponse) CopilotResponse {
	start := time.Now()
	reqCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()

	type compactItem struct {
		Code           string  `json:"code"`
		Title          string  `json:"title"`
		ItemType       string  `json:"item_type"`
		Status         string  `json:"status"`
		SLAStatus      string  `json:"sla_status"`
		AssigneeName   string  `json:"assignee_name"`
		Area           string  `json:"area"`
		AllocatedHours float64 `json:"allocated_hours"`
		EstimatedHours float64 `json:"estimated_hours"`
		BlockedReason  string  `json:"blocked_reason,omitempty"`
	}
	compact := make([]compactItem, 0, len(flatItems))
	for _, it := range flatItems {
		compact = append(compact, compactItem{
			Code:           it.Code,
			Title:          it.Title,
			ItemType:       it.ItemType,
			Status:         it.Status,
			SLAStatus:      it.SLAStatus,
			AssigneeName:   it.AssigneeName,
			Area:           it.Area,
			AllocatedHours: it.AllocatedHours,
			EstimatedHours: it.EstimatedHours,
			BlockedReason:  it.BlockedReason,
		})
	}

	payload := map[string]any{
		"space_key":     spaceKey,
		"question":      question,
		"items_context": compact,
		"items":         compact,
		"context": map[string]any{
			"space_key": spaceKey,
			"items":     compact,
			"overview":  overview,
		},
	}
	if overview != nil {
		payload["sla_summary"] = overview.SLASummary
		payload["hours_by_area"] = overview.HoursByArea
	}

	if rawBody, err := json.Marshal(payload); err == nil {
		if req, reqErr := http.NewRequestWithContext(reqCtx, http.MethodPost, c.baseURL+"/v1/copilot-ask", bytes.NewReader(rawBody)); reqErr == nil {
			req.Header.Set("Content-Type", "application/json")
			if resp, doErr := c.httpClient.Do(req); doErr == nil {
				defer resp.Body.Close()
				if resp.StatusCode >= 200 && resp.StatusCode < 300 {
					var parsed struct {
						AnswerMarkdown string   `json:"answer_markdown"`
						Answer         string   `json:"answer"`
						CitedCodes     []string `json:"cited_codes"`
						Model          string   `json:"model"`
						LatencyMs      int64    `json:"latency_ms"`
					}
					if json.NewDecoder(resp.Body).Decode(&parsed) == nil {
						ans := strings.TrimSpace(parsed.AnswerMarkdown)
						if ans == "" {
							ans = strings.TrimSpace(parsed.Answer)
						}
						if ans != "" {
							if parsed.CitedCodes == nil {
								parsed.CitedCodes = []string{}
							}
							if parsed.Model == "" {
								parsed.Model = "ia-permatrack"
							}
							if parsed.LatencyMs <= 0 {
								parsed.LatencyMs = time.Since(start).Milliseconds()
							}
							return CopilotResponse{
								AnswerMarkdown: ans,
								CitedCodes:     parsed.CitedCodes,
								Model:          parsed.Model,
								LatencyMs:      parsed.LatencyMs,
							}
						}
					}
				}
			}
		}
	}

	return buildDeterministicCopilotAnswer(spaceKey, question, flatItems, overview, start)
}

func buildDeterministicCopilotAnswer(spaceKey, question string, flatItems []*models.WorkItem, overview *models.OverviewResponse, start time.Time) CopilotResponse {
	citedSet := make(map[string]bool)
	cited := make([]string, 0, 6)
	addCode := func(code string) {
		if code != "" && !citedSet[code] && len(cited) < 8 {
			citedSet[code] = true
			cited = append(cited, code)
		}
	}

	var blocked, breached, atRisk, epics []*models.WorkItem
	for _, it := range flatItems {
		if it.Status == "BLOCKED" {
			blocked = append(blocked, it)
		}
		if it.SLAStatus == "breached" {
			breached = append(breached, it)
		} else if it.SLAStatus == "at_risk" {
			atRisk = append(atRisk, it)
		}
		if it.ItemType == "Epic" {
			epics = append(epics, it)
		}
	}

	var md strings.Builder
	fmt.Fprintf(&md, "### Diagnóstico Auditado (`%s` — Guarda Determinística `N0`)\n\n", spaceKey)
	if overview != nil {
		fmt.Fprintf(&md, "- **Conformidade de SLA:** `%.1f%%` (`%d` no prazo, `%d` em risco, `%d` estourados de `%d` itens).\n",
			overview.SLASummary.CompliancePct,
			overview.SLASummary.OnTrackCount,
			overview.SLASummary.AtRiskCount,
			overview.SLASummary.BreachedCount,
			overview.TotalItems,
		)
	}

	if len(blocked) > 0 {
		md.WriteString("\n#### Itens Bloqueados (`BLOCKED` — SLA Pausado)\n")
		for _, it := range blocked {
			addCode(it.Code)
			reason := it.BlockedReason
			if reason == "" {
				reason = "Sem justificativa detalhada"
			}
			fmt.Fprintf(&md, "- **`%s`** — *%s* (%s): %s (`%d min` bloqueados).\n", it.Code, it.Title, it.AssigneeName, reason, it.BlockedBusinessMins)
		}
	}

	if len(breached) > 0 || len(atRisk) > 0 {
		md.WriteString("\n#### Atenção de SLA (`Breached` / `At Risk`)\n")
		for _, it := range breached {
			addCode(it.Code)
			fmt.Fprintf(&md, "- **`%s`** [`BREACHED`] — *%s* (`%.1fh` alocadas / meta `%.1fh`).\n", it.Code, it.Title, it.AllocatedHours, it.SLATargetHours)
		}
		for _, it := range atRisk {
			if it.Status == "BLOCKED" {
				continue
			}
			addCode(it.Code)
			fmt.Fprintf(&md, "- **`%s`** [`AT RISK`] — *%s* (`%.1fh` alocadas / meta `%.1fh`).\n", it.Code, it.Title, it.AllocatedHours, it.SLATargetHours)
		}
	}

	if len(epics) > 0 {
		md.WriteString("\n#### Épicos Ativos & Roll-up de Horas\n")
		for _, ep := range epics {
			addCode(ep.Code)
			fmt.Fprintf(&md, "- **`%s`** — *%s*: `%.1fh` acumuladas (`%d%%` concluído, `%d%%` em andamento, `%d` entregas filhas).\n",
				ep.Code, ep.Title, ep.AllocatedHours,
				ep.ProgressBreakdown.DonePct, ep.ProgressBreakdown.ActivePct, ep.ProgressBreakdown.ChildrenCount)
		}
	}

	lat := time.Since(start).Milliseconds()
	if lat <= 0 {
		lat = 1
	}
	return CopilotResponse{
		AnswerMarkdown: md.String(),
		CitedCodes:     cited,
		Model:          "n0-local-fallback",
		LatencyMs:      lat,
	}
}

type WorkspaceSyncPayload struct {
	Source         string                      `json:"source"`
	BytesProcessed int64                       `json:"bytes_processed"`
	Users          []db.WorkspaceDirectoryUser `json:"users"`
}

func (c *IAClient) FetchWorkspaceDirectory(ctx context.Context) (*WorkspaceSyncPayload, error) {
	reqCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()

	req, err := http.NewRequestWithContext(reqCtx, http.MethodPost, c.baseURL+"/v1/workspace/directory", bytes.NewReader([]byte("{}")))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	client := &http.Client{Timeout: 20 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("serviço de diretório indisponível (%s): %w", c.baseURL, err)
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		var errBody map[string]any
		_ = json.NewDecoder(resp.Body).Decode(&errBody)
		msg, _ := errBody["detail"].(string)
		if msg == "" {
			msg = fmt.Sprintf("HTTP %d na consulta ao diretório Workspace", resp.StatusCode)
		}
		return nil, fmt.Errorf("%s", msg)
	}

	var out WorkspaceSyncPayload
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		return nil, err
	}
	return &out, nil
}
