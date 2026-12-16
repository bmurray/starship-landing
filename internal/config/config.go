// Package config loads the Starship Landing configuration through pkl-loader.
//
// The only process environment variable is CONFIG_FILE. It may point at a
// .pkl file (evaluated against the embedded schema), a pre-rendered .pklbin,
// or a .json / .yaml file. With no extension the loader tries each in that order.
package config

import (
	"context"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	pklloader "github.com/bmurray/pkl-loader"

	schema "github.com/bmurray/starship-landing/config"
	"github.com/bmurray/starship-landing/internal/gen/appconfig"

	// Register Pkl type mappings (init side effects).
	_ "github.com/bmurray/starship-landing/internal/gen/otel"
)

// EnvVar is the only environment variable the application reads for configuration.
const EnvVar = "CONFIG_FILE"

// Path returns the configured config file path or an error if unset.
func Path() (string, error) {
	p := strings.TrimSpace(os.Getenv(EnvVar))
	if p == "" {
		return "", fmt.Errorf("%s is not set", EnvVar)
	}
	return p, nil
}

// Load reads and validates the application configuration at path.
func Load(ctx context.Context, path string) (*appconfig.AppConfig, error) {
	if strings.TrimSpace(path) == "" {
		return nil, fmt.Errorf("config path is empty")
	}
	abs := path
	if a, err := filepath.Abs(path); err == nil {
		abs = a
	}
	cfg, err := pklloader.Load[appconfig.AppConfig](ctx, abs,
		// Runtime configs amend "@schema/AppConfig.pkl".
		pklloader.WithSchema(schema.SchemaFS),
	)
	if err != nil {
		return nil, fmt.Errorf("load config %s: %w", path, err)
	}
	if err := Validate(cfg); err != nil {
		return nil, fmt.Errorf("config %s: %w", path, err)
	}
	return cfg, nil
}

// Validate checks what the schema's types cannot express.
func Validate(c *appconfig.AppConfig) error {
	if c.Server.Port == 0 {
		return fmt.Errorf("server.port must be set")
	}
	if c.Server.DevProxy != nil && *c.Server.DevProxy != "" {
		u, err := url.Parse(*c.Server.DevProxy)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
			return fmt.Errorf("server.devProxy must be an http(s) URL, got %q", *c.Server.DevProxy)
		}
	}
	if c.Otel.Enabled && c.Otel.Endpoint == "" {
		return fmt.Errorf("otel.endpoint must be set when otel is enabled")
	}
	if c.Otel.TraceSampleRatio < 0 || c.Otel.TraceSampleRatio > 1 {
		return fmt.Errorf("otel.traceSampleRatio must be between 0 and 1")
	}
	return nil
}
