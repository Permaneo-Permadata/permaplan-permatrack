package sse

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"
)

type Event struct {
	Type      string `json:"type"`
	SpaceKey  string `json:"space_key,omitempty"`
	ItemID    string `json:"item_id,omitempty"`
	WorklogID string `json:"worklog_id,omitempty"`
	Timestamp string `json:"ts,omitempty"`
}

type Client struct {
	Ch            chan []byte
	UserID        string
	IsMainAdmin   bool
	AllowedSpaces map[string]bool
	CanAccess     func(spaceKey string) bool
}

type Hub struct {
	mu      sync.RWMutex
	clients map[*Client]struct{}
	byChan  map[chan []byte]*Client
}

func NewHub() *Hub {
	return &Hub{
		clients: make(map[*Client]struct{}),
		byChan:  make(map[chan []byte]*Client),
	}
}

func (h *Hub) Subscribe() chan []byte {
	c := h.SubscribeClient("", false, nil, nil)
	return c.Ch
}

func (h *Hub) SubscribeClient(userID string, isMainAdmin bool, allowedSpaces map[string]bool, canAccess func(spaceKey string) bool) *Client {
	normAllowed := make(map[string]bool, len(allowedSpaces))
	for k, v := range allowedSpaces {
		if v {
			normAllowed[strings.ToUpper(strings.TrimSpace(k))] = true
		}
	}
	c := &Client{
		Ch:            make(chan []byte, 64),
		UserID:        userID,
		IsMainAdmin:   isMainAdmin,
		AllowedSpaces: normAllowed,
		CanAccess:     canAccess,
	}
	h.mu.Lock()
	h.clients[c] = struct{}{}
	h.byChan[c.Ch] = c
	h.mu.Unlock()
	return c
}

func (h *Hub) Unsubscribe(ch chan []byte) {
	h.mu.Lock()
	if c, exists := h.byChan[ch]; exists {
		delete(h.byChan, ch)
		delete(h.clients, c)
		close(c.Ch)
	}
	h.mu.Unlock()
}

func (h *Hub) UnsubscribeClient(c *Client) {
	if c == nil {
		return
	}
	h.mu.Lock()
	if _, exists := h.clients[c]; exists {
		delete(h.clients, c)
		delete(h.byChan, c.Ch)
		close(c.Ch)
	}
	h.mu.Unlock()
}

func (h *Hub) ClientCount() int {
	h.mu.RLock()
	defer h.mu.RUnlock()
	return len(h.clients)
}

func (c *Client) allowsSpace(spaceKey string) bool {
	if spaceKey == "" || c.IsMainAdmin {
		return true
	}
	if c.CanAccess != nil {
		return c.CanAccess(spaceKey)
	}
	return c.AllowedSpaces[spaceKey]
}

func (h *Hub) BroadcastSpace(spaceKey string, ev Event) {
	ev.SpaceKey = strings.ToUpper(strings.TrimSpace(spaceKey))
	h.Broadcast(ev)
}

func (h *Hub) Broadcast(ev Event) {
	if ev.Timestamp == "" {
		ev.Timestamp = time.Now().UTC().Format(time.RFC3339Nano)
	}
	spaceKey := strings.ToUpper(strings.TrimSpace(ev.SpaceKey))
	ev.SpaceKey = spaceKey
	raw, err := json.Marshal(ev)
	if err != nil {
		return
	}

	h.mu.RLock()
	snapshot := make([]*Client, 0, len(h.clients))
	for c := range h.clients {
		snapshot = append(snapshot, c)
	}
	h.mu.RUnlock()

	authorized := make([]*Client, 0, len(snapshot))
	for _, c := range snapshot {
		if c.allowsSpace(spaceKey) {
			authorized = append(authorized, c)
		}
	}

	h.mu.RLock()
	for _, c := range authorized {
		if _, exists := h.clients[c]; !exists {
			continue
		}
		select {
		case c.Ch <- raw:
		default:
			// Drop if client buffer is full so mutations never block
		}
	}
	h.mu.RUnlock()
}

func (h *Hub) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	h.ServeHTTPForUser(w, r, "", false, nil, nil)
}

func (h *Hub) ServeHTTPForUser(w http.ResponseWriter, r *http.Request, userID string, isMainAdmin bool, allowedSpaces map[string]bool, canAccess func(spaceKey string) bool) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming unsupported", http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache, no-transform")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)

	c := h.SubscribeClient(userID, isMainAdmin, allowedSpaces, canAccess)
	defer h.UnsubscribeClient(c)

	// Send initial handshake immediately
	_, _ = fmt.Fprint(w, "data: {\"type\":\"connected\"}\n\n")
	flusher.Flush()

	ticker := time.NewTicker(20 * time.Second)
	defer ticker.Stop()

	ctx := r.Context()
	for {
		select {
		case <-ctx.Done():
			return
		case msg, open := <-c.Ch:
			if !open {
				return
			}
			_, _ = fmt.Fprintf(w, "data: %s\n\n", msg)
			flusher.Flush()
		case <-ticker.C:
			_, _ = fmt.Fprint(w, ": keepalive\n\n")
			flusher.Flush()
		}
	}
}
