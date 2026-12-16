package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/permaneo/permaplan-api/internal/db"
	"github.com/permaneo/permaplan-api/internal/models"
)

type IAClient struct {
	baseURL    string
	timeout    time.Duration
	httpClient *http.Client
}

func NewIAClient(baseURL string) *IAClient {
	baseURL = strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if baseURL == "" {
		baseURL = "http://127.0.0.1:8090"
	}
	timeoutSec := 15
	if raw := strings.TrimSpace(os.Getenv("IA_TIMEOUT_SECONDS")); raw != "" {
		if parsed, err := strconv.Atoi(raw); err == nil && parsed > 0 && parsed <= 120 {
			timeoutSec = parsed
		}
	}
	timeout := time.Duration(timeoutSec) * time.Second
	return &IAClient{
		baseURL: baseURL,
		timeout: timeout,
		httpClient: &http.Client{
			Timeout: timeout,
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
	reqCtx, cancel := context.WithTimeout(ctx, c.timeout)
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
			InjectOutboundTraceAndCloudRunAuth(reqCtx, req, c.baseURL)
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

type compactCopilotItem struct {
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

func truncateStr(s string, max int) string {
	if len(s) <= max {
		return s
	}
	if max <= 3 {
		return s[:max]
	}
	return s[:max-3] + "..."
}

func sliceRelevantCopilotItems(question string, flatItems []*models.WorkItem) []compactCopilotItem {
	const maxItems = 30
	const maxEstimatedTokens = 900 // ~3600 bytes JSON

	qLower := strings.ToLower(question)
	type scoredItem struct {
		it    *models.WorkItem
		score int
	}
	scored := make([]scoredItem, 0, len(flatItems))
	for _, it := range flatItems {
		sc := 0
		if qLower != "" {
			if it.Code != "" && strings.Contains(qLower, strings.ToLower(it.Code)) {
				sc += 100
			}
			for _, tok := range strings.Fields(qLower) {
				if len(tok) >= 3 && strings.Contains(strings.ToLower(it.Title), tok) {
					sc += 20
					break
				}
			}
		}
		if it.SLAStatus == "breached" {
			sc += 50
		} else if it.SLAStatus == "at_risk" {
			sc += 35
		}
		if it.Status == "BLOCKED" {
			sc += 40
		} else if it.Status == "IN_PROGRESS" || it.Status == "VALIDATION" {
			sc += 25
		} else if it.Status != "DONE" {
			sc += 10
		}
		if it.ItemType == "Epic" {
			sc += 15
		}
		scored = append(scored, scoredItem{it: it, score: sc})
	}
	sort.SliceStable(scored, func(i, j int) bool {
		return scored[i].score > scored[j].score
	})

	limit := len(scored)
	if limit > maxItems {
		limit = maxItems
	}
	compact := make([]compactCopilotItem, 0, limit)
	approxBytes := 2
	for i := 0; i < limit; i++ {
		it := scored[i].it
		ci := compactCopilotItem{
			Code:           it.Code,
			Title:          truncateStr(it.Title, 80),
			ItemType:       it.ItemType,
			Status:         it.Status,
			SLAStatus:      it.SLAStatus,
			AssigneeName:   it.AssigneeName,
			Area:           it.Area,
			AllocatedHours: it.AllocatedHours,
			EstimatedHours: it.EstimatedHours,
			BlockedReason:  truncateStr(it.BlockedReason, 80),
		}
		b, _ := json.Marshal(ci)
		if len(compact) > 0 && (approxBytes+len(b)+1)/4 > maxEstimatedTokens {
			break
		}
		approxBytes += len(b) + 1
		compact = append(compact, ci)
	}
	return compact
}

func (c *IAClient) CopilotAsk(ctx context.Context, spaceKey, question string, flatItems []*models.WorkItem, overview *models.OverviewResponse) CopilotResponse {
	start := time.Now()
	reqCtx, cancel := context.WithTimeout(ctx, c.timeout)
	defer cancel()

	compact := sliceRelevantCopilotItems(question, flatItems)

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
			InjectOutboundTraceAndCloudRunAuth(reqCtx, req, c.baseURL)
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
	reqCtx, cancel := context.WithTimeout(ctx, c.timeout)
	defer cancel()

	req, err := http.NewRequestWithContext(reqCtx, http.MethodPost, c.baseURL+"/v1/workspace/directory", bytes.NewReader([]byte("{}")))
	if err != nil {
		return nil, err
	}
	InjectOutboundTraceAndCloudRunAuth(reqCtx, req, c.baseURL)
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.httpClient.Do(req)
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

type EpicWBSTask struct {
	Title          string   `json:"title"`
	Description    string   `json:"description"`
	ItemType       string   `json:"item_type"`
	EstimatedHours float64  `json:"estimated_hours"`
	Priority       string   `json:"priority"`
	Subtasks       []string `json:"subtasks,omitempty"`
}

type EpicPlanResponse struct {
	SpaceKey       string        `json:"space_key"`
	EpicTitle      string        `json:"epic_title"`
	Summary        string        `json:"summary"`
	TotalEstHours  float64       `json:"total_estimated_hours"`
	Tasks          []EpicWBSTask `json:"tasks"`
	IASource       string        `json:"ia_source"`
	LatencyMs      int64         `json:"latency_ms"`
}

func (c *IAClient) PlanEpicWBS(ctx context.Context, spaceKey, title, description, area string, targetHours float64) *EpicPlanResponse {
	start := time.Now()
	reqCtx, cancel := context.WithTimeout(ctx, c.timeout)
	defer cancel()

	payload := map[string]any{
		"space_key":       spaceKey,
		"title":           title,
		"description":     description,
		"area":            area,
		"estimated_hours": targetHours,
	}
	if rawBody, err := json.Marshal(payload); err == nil {
		if req, reqErr := http.NewRequestWithContext(reqCtx, http.MethodPost, c.baseURL+"/v1/plan/breakdown-epic", bytes.NewReader(rawBody)); reqErr == nil {
			req.Header.Set("Content-Type", "application/json")
			InjectOutboundTraceAndCloudRunAuth(reqCtx, req, c.baseURL)
			if resp, doErr := c.httpClient.Do(req); doErr == nil {
				defer resp.Body.Close()
				if resp.StatusCode >= 200 && resp.StatusCode < 300 {
					var parsed EpicPlanResponse
					if json.NewDecoder(resp.Body).Decode(&parsed) == nil && len(parsed.Tasks) > 0 {
						parsed.SpaceKey = spaceKey
						if parsed.EpicTitle == "" {
							parsed.EpicTitle = title
						}
						parsed.IASource = "ia-permatrack"
						if parsed.LatencyMs <= 0 {
							parsed.LatencyMs = time.Since(start).Milliseconds()
						}
						return &parsed
					}
				}
			}
		}
	}

	if targetHours <= 0 {
		targetHours = 24.0
	}
	t1 := float64(int(targetHours*0.25*10)) / 10
	t2 := float64(int(targetHours*0.50*10)) / 10
	t3 := float64(int((targetHours-t1-t2)*10)) / 10
	return &EpicPlanResponse{
		SpaceKey:      spaceKey,
		EpicTitle:     title,
		Summary:       fmt.Sprintf("WBS determinístico N0 gerado para '%s' (%s).", title, area),
		TotalEstHours: targetHours,
		Tasks: []EpicWBSTask{
			{
				Title:          "Refinamento Técnico & Critérios de Aceite",
				Description:    "Levantamento de requisitos, contratos e dependências para " + title,
				ItemType:       "Task",
				EstimatedHours: t1,
				Priority:       "medium",
				Subtasks:       []string{"Validar escopo e dependências", "Definir critérios de homologação"},
			},
			{
				Title:          "Implementação Principal & Integração",
				Description:    "Execução técnica core e testes unitários/integração",
				ItemType:       "Story",
				EstimatedHours: t2,
				Priority:       "high",
				Subtasks:       []string{"Desenvolvimento core", "Testes automatizados e revisão"},
			},
			{
				Title:          "Homologação, Observabilidade & Rollout",
				Description:    "Validação em staging, telemetria e publicação controlada",
				ItemType:       "Task",
				EstimatedHours: t3,
				Priority:       "medium",
				Subtasks:       []string{"Checklist QA & rollback", "Deploy e monitoramento"},
			},
		},
		IASource:  "n0-deterministic-fallback",
		LatencyMs: time.Since(start).Milliseconds(),
	}
}

type SLARiskItem struct {
	ItemID          string  `json:"item_id"`
	Code            string  `json:"code"`
	Title           string  `json:"title"`
	Status          string  `json:"status"`
	SLAStatus       string  `json:"sla_status"`
	RiskScore       float64 `json:"risk_score"`
	RiskLevel       string  `json:"risk_level"`
	Reason          string  `json:"reason"`
	RecommendedNext string  `json:"recommended_action"`
}

type SLARiskResponse struct {
	SpaceKey  string        `json:"space_key"`
	Items     []SLARiskItem `json:"items"`
	IASource  string        `json:"ia_source"`
	LatencyMs int64         `json:"latency_ms"`
}

func (c *IAClient) PredictSLARisk(ctx context.Context, spaceKey string, items []*models.WorkItem) *SLARiskResponse {
	start := time.Now()
	reqCtx, cancel := context.WithTimeout(ctx, c.timeout)
	defer cancel()

	compact := sliceRelevantCopilotItems("sla risk breached blocked", items)
	payload := map[string]any{
		"space_key": spaceKey,
		"items":     compact,
	}
	if rawBody, err := json.Marshal(payload); err == nil {
		if req, reqErr := http.NewRequestWithContext(reqCtx, http.MethodPost, c.baseURL+"/v1/predict/sla-risk", bytes.NewReader(rawBody)); reqErr == nil {
			req.Header.Set("Content-Type", "application/json")
			InjectOutboundTraceAndCloudRunAuth(reqCtx, req, c.baseURL)
			if resp, doErr := c.httpClient.Do(req); doErr == nil {
				defer resp.Body.Close()
				if resp.StatusCode >= 200 && resp.StatusCode < 300 {
					var parsed SLARiskResponse
					if json.NewDecoder(resp.Body).Decode(&parsed) == nil && parsed.Items != nil {
						parsed.SpaceKey = spaceKey
						parsed.IASource = "ia-permatrack"
						if parsed.LatencyMs <= 0 {
							parsed.LatencyMs = time.Since(start).Milliseconds()
						}
						return &parsed
					}
				}
			}
		}
	}

	riskItems := make([]SLARiskItem, 0, len(items))
	for _, it := range items {
		if it.Status == "DONE" {
			continue
		}
		score := 0.15
		level := "low"
		reason := "Consumo de SLA dentro da janela esperada."
		next := "Manter cadência atual."
		if it.SLAStatus == "breached" {
			score = 0.95
			level = "critical"
			reason = fmt.Sprintf("SLA estourado (%.1fh / meta %.1fh).", it.AllocatedHours, it.SLATargetHours)
			next = "Priorizar desbloqueio e reavaliar escopo/prazo."
		} else if it.SLAStatus == "at_risk" {
			score = 0.75
			level = "high"
			reason = fmt.Sprintf("Consumo próximo ao limite (%.1fh / meta %.1fh).", it.AllocatedHours, it.SLATargetHours)
			next = "Acompanhar entrega diária para evitar estouro."
		} else if it.Status == "BLOCKED" {
			score = 0.70
			level = "high"
			reason = "Item em BLOCKED aguardando resolução de impedimento."
			next = "Escalar impedimento registrado no ledger."
		}
		if score >= 0.5 {
			riskItems = append(riskItems, SLARiskItem{
				ItemID:          it.ID,
				Code:            it.Code,
				Title:           it.Title,
				Status:          it.Status,
				SLAStatus:       it.SLAStatus,
				RiskScore:       score,
				RiskLevel:       level,
				Reason:          reason,
				RecommendedNext: next,
			})
		}
	}
	sort.SliceStable(riskItems, func(i, j int) bool {
		return riskItems[i].RiskScore > riskItems[j].RiskScore
	})
	return &SLARiskResponse{
		SpaceKey:  spaceKey,
		Items:     riskItems,
		IASource:  "n0-deterministic-fallback",
		LatencyMs: time.Since(start).Milliseconds(),
	}
}
