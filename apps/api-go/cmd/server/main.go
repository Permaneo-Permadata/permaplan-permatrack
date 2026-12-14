package main

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/permaneo/permaplan-api/internal/db"
	"github.com/permaneo/permaplan-api/internal/handlers"
	"github.com/permaneo/permaplan-api/internal/sse"
)

func main() {
	port := strings.TrimSpace(os.Getenv("PORT"))
	if port == "" {
		port = "8080"
	}
	databaseURL := strings.TrimSpace(os.Getenv("DATABASE_URL"))
	sqlitePath := strings.TrimSpace(os.Getenv("SQLITE_PATH"))
	if sqlitePath == "" {
		sqlitePath = "./data/permaplan.db"
	}

	ctx := context.Background()
	store, err := db.Open(ctx, databaseURL, sqlitePath)
	if err != nil {
		log.Fatalf("[permaplan-api] fatal database init error: %v", err)
	}
	defer func() { _ = store.Close() }()

	for _, arg := range os.Args[1:] {
		if arg == "--migrate-only" {
			log.Printf("[permaplan-api] database migration & V2 backfill completed cleanly (driver=%s, sqlite=%s)", store.Driver(), sqlitePath)
			return
		}
	}

	hub := sse.NewHub()
	cfg := handlers.DefaultConfigFromEnv()
	api := handlers.NewAPI(store, hub, cfg)

	srv := &http.Server{
		Addr:              ":" + port,
		Handler:           api.Router(),
		ReadHeaderTimeout: 10 * time.Second,
		// WriteTimeout is intentionally 0 so long-lived SSE streams (/api/events) are never killed prematurely
		WriteTimeout: 0,
		IdleTimeout:  120 * time.Second,
	}

	go func() {
		log.Printf("[permaplan-api] listening on :%s (driver=%s, auth_mode=%s, header_switch=%v, ia_url=%s)",
			port, store.Driver(), cfg.AuthMode, cfg.AllowHeaderSwitch, cfg.IAServiceURL)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("[permaplan-api] server error: %v", err)
		}
	}()

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, os.Interrupt, syscall.SIGTERM)
	<-stop

	log.Println("[permaplan-api] shutting down gracefully...")
	shutCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = srv.Shutdown(shutCtx)
}
