// Package server assembles the HTTP mux: the health endpoint, the embedded SPA
// (or the Vite dev proxy) and a small middleware chain, then runs it with
// graceful shutdown.
package server

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strings"
	"time"

	"go.opentelemetry.io/contrib/instrumentation/net/http/otelhttp"

	"github.com/bmurray/starship-landing/internal/gen/appconfig"
)

// Server is the configured HTTP server.
type Server struct {
	cfg  appconfig.Server
	http *http.Server
}

// New builds the handler chain. staticFS is the built web app (dist at its
// root); it may be nil when cfg.DevProxy is set.
func New(cfg appconfig.Server, staticFS fs.FS, version string) (*Server, error) {
	h, err := Handler(cfg, staticFS, version)
	if err != nil {
		return nil, err
	}
	return &Server{
		cfg: cfg,
		http: &http.Server{
			Addr:              net.JoinHostPort(cfg.Host, fmt.Sprint(cfg.Port)),
			Handler:           h,
			ReadHeaderTimeout: time.Duration(cfg.ReadHeaderTimeoutSeconds) * time.Second,
		},
	}, nil
}

// Handler is the full HTTP handler: routes plus middleware.
func Handler(cfg appconfig.Server, staticFS fs.FS, version string) (http.Handler, error) {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/healthz", healthz(version))
	// Without this, other methods would fall through to the /api/ 404.
	mux.HandleFunc("/api/healthz", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Allow", "GET, HEAD")
		writeJSON(w, http.StatusMethodNotAllowed, `{"error":"method not allowed"}`)
	})
	mux.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusNotFound, `{"error":"not found"}`)
	})

	if cfg.DevProxy != nil && *cfg.DevProxy != "" {
		target, err := url.Parse(*cfg.DevProxy)
		if err != nil {
			return nil, fmt.Errorf("server.devProxy: %w", err)
		}
		proxy := httputil.NewSingleHostReverseProxy(target)
		proxy.ErrorHandler = func(w http.ResponseWriter, r *http.Request, err error) {
			http.Error(w, "dev server unavailable: "+err.Error()+"\nrun `make web-dev`", http.StatusBadGateway)
		}
		// Every method and the Vite HMR websocket go through unchanged.
		mux.Handle("/", proxy)
		slog.Info("proxying frontend to dev server", slog.String("target", target.String()))
	} else {
		if staticFS == nil {
			return nil, errors.New("no embedded web assets and no server.devProxy configured")
		}
		spa, err := newSPA(staticFS)
		if err != nil {
			return nil, err
		}
		// "/" rather than "GET /": a method pattern would conflict with "/api/".
		// The SPA answers 405 to anything but GET and HEAD itself.
		mux.Handle("/", spa)
	}

	var h http.Handler = mux
	h = securityHeaders(h)
	h = logRequests(h)
	h = recoverPanics(h)
	h = otelhttp.NewHandler(h, "http.server", otelhttp.WithSpanNameFormatter(func(_ string, r *http.Request) string {
		if strings.HasPrefix(r.URL.Path, "/api/") {
			return r.Method + " " + r.URL.Path
		}
		return r.Method + " static"
	}))
	return h, nil
}

// Run serves until ctx is cancelled, then drains within shutdownTimeoutSeconds.
func (s *Server) Run(ctx context.Context) error {
	s.http.BaseContext = func(net.Listener) context.Context { return ctx }
	errCh := make(chan error, 1)
	go func() {
		slog.Info("listening", slog.String("addr", s.http.Addr))
		if err := s.http.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- err
		}
		close(errCh)
	}()
	select {
	case err := <-errCh:
		return err
	case <-ctx.Done():
	}
	// ctx is cancelled by now: the drain needs its own deadline.
	shutdownCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), time.Duration(s.cfg.ShutdownTimeoutSeconds)*time.Second)
	defer cancel()
	slog.Info("shutting down")
	return s.http.Shutdown(shutdownCtx)
}

func healthz(version string) http.HandlerFunc {
	body := fmt.Sprintf(`{"ok":true,"version":%q}`, version)
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		writeJSON(w, http.StatusOK, body)
	}
}

func writeJSON(w http.ResponseWriter, status int, body string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_, _ = w.Write([]byte(body))
}

func securityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "strict-origin-when-cross-origin")
		next.ServeHTTP(w, r)
	})
}

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (s *statusRecorder) WriteHeader(code int) {
	s.status = code
	s.ResponseWriter.WriteHeader(code)
}

// Unwrap lets http.ResponseController reach the underlying writer (flush, hijack for the dev proxy's websocket).
func (s *statusRecorder) Unwrap() http.ResponseWriter { return s.ResponseWriter }

func logRequests(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		rec := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(rec, r)
		level := slog.LevelDebug
		if rec.status >= 500 {
			level = slog.LevelWarn
		}
		slog.Log(r.Context(), level, "http request",
			slog.String("method", r.Method),
			slog.String("path", r.URL.Path),
			slog.Int("status", rec.status),
			slog.Duration("duration", time.Since(start)))
	})
}

func recoverPanics(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if v := recover(); v != nil {
				if v == http.ErrAbortHandler {
					panic(v)
				}
				slog.ErrorContext(r.Context(), "panic serving request", slog.Any("panic", v), slog.String("path", r.URL.Path))
				http.Error(w, "internal server error", http.StatusInternalServerError)
			}
		}()
		next.ServeHTTP(w, r)
	})
}
