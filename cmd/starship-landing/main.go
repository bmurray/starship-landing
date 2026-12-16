// Command starship-landing serves the Starship Landing web game: the embedded
// static build (or a proxy to the Vite dev server) plus a health endpoint.
package main

import (
	"context"
	"log/slog"
	"os"
	"os/signal"
	"syscall"
	"time"

	"go.opentelemetry.io/contrib/bridges/otelslog"

	"github.com/bmurray/starship-landing/internal/config"
	"github.com/bmurray/starship-landing/internal/logging"
	"github.com/bmurray/starship-landing/internal/otel"
	"github.com/bmurray/starship-landing/internal/process"
	"github.com/bmurray/starship-landing/internal/server"
)

// version is set by the release build (-ldflags "-X main.version=vX.Y.Z").
var version = "dev"

func main() {
	if err := run(); err != nil {
		slog.Error("fatal", slog.String("error", err.Error()))
		os.Exit(1)
	}
}

func run() error {
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	process.StartZombieReaper(ctx)

	slog.SetDefault(logging.New(slog.LevelInfo))

	path, err := config.Path()
	if err != nil {
		return err
	}
	cfg, err := config.Load(ctx, path)
	if err != nil {
		return err
	}
	level := logging.ParseLevel(cfg.LogLevel)
	slog.SetDefault(logging.New(level))

	tel, otelShutdown, err := otel.Setup(ctx, cfg.Otel, version)
	if err != nil {
		return err
	}
	defer func() {
		// The root context is already cancelled here; give exporters a fresh deadline to flush.
		sctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := otelShutdown(sctx); err != nil {
			slog.Warn("otel shutdown", slog.String("error", err.Error()))
		}
	}()
	if tel != nil {
		slog.SetDefault(logging.New(level, otelslog.NewHandler(cfg.Otel.ServiceName, otelslog.WithLoggerProvider(tel.LoggerProvider))))
		slog.Info("opentelemetry enabled", slog.String("endpoint", cfg.Otel.Endpoint))
	}
	slog.Info("starting starship-landing", slog.String("version", version), slog.String("config", path))

	srv, err := server.New(cfg.Server, webFS(), version)
	if err != nil {
		return err
	}
	return srv.Run(ctx)
}
