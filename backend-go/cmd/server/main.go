package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"corp_dir_plus/backend/internal/api"
	"github.com/jackc/pgx/v5/pgxpool"
)

func main() {
	if err := run(); err != nil {
		slog.Error("server stopped", "error", err)
		os.Exit(1)
	}
}

func run() error {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	cfg, err := api.LoadConfig()
	if err != nil {
		return err
	}
	poolConfig, err := pgxpool.ParseConfig(cfg.DatabaseURL)
	if err != nil {
		return errors.New("invalid DATABASE_URL")
	}
	poolConfig.MaxConns = 12
	poolConfig.ConnConfig.RuntimeParams["statement_timeout"] = "5000"
	pool, err := pgxpool.NewWithConfig(ctx, poolConfig)
	if err != nil {
		return errors.New("cannot open database pool")
	}
	defer pool.Close()
	initCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	handler, err := api.New(initCtx, pool, cfg)
	if err != nil {
		return err
	}
	maintenanceCtx, stopMaintenance := context.WithCancel(ctx)
	maintenanceDone := make(chan struct{})
	go func() {
		defer close(maintenanceDone)
		api.Maintain(maintenanceCtx, pool)
	}()
	defer func() {
		stopMaintenance()
		<-maintenanceDone
	}()
	done := make(chan error, 1)
	server := &http.Server{
		Addr: ":8080", Handler: handler, ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout: 3 * time.Minute, WriteTimeout: 3 * time.Minute,
		IdleTimeout: 60 * time.Second, MaxHeaderBytes: 32 << 10,
	}
	go func() { done <- server.ListenAndServe() }()
	select {
	case <-ctx.Done():
		shutdown, release := context.WithTimeout(context.Background(), 10*time.Second)
		defer release()
		return server.Shutdown(shutdown)
	case err := <-done:
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return err
	}
}
