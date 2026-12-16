package config

import (
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/bmurray/starship-landing/internal/gen/appconfig"
)

// TestConfigsLoad loads every committed config and every config `make
// deploy-render` wrote through pkl-loader, exactly as the binary does.
func TestConfigsLoad(t *testing.T) {
	if _, err := exec.LookPath("pkl"); err != nil {
		t.Skip("pkl CLI not on PATH")
	}
	_, file, _, _ := runtime.Caller(0)
	root := filepath.Join(filepath.Dir(file), "..", "..")
	paths, _ := filepath.Glob(filepath.Join(root, "configs", "*.pkl"))
	rendered, _ := filepath.Glob(filepath.Join(root, "deploy", "*", "out", "appconfig", "*.pkl"))
	paths = append(paths, rendered...)
	for _, p := range paths {
		if strings.HasSuffix(p, ".local.pkl") {
			continue
		}
		c, err := Load(t.Context(), p)
		if err != nil {
			t.Errorf("%s: %v", p, err)
			continue
		}
		if c.Server.Port != 31280 {
			t.Errorf("%s: server.port = %d, want 31280", p, c.Server.Port)
		}
	}
}

func TestValidate(t *testing.T) {
	str := func(s string) *string { return &s }
	ok := func() *appconfig.AppConfig {
		c := &appconfig.AppConfig{}
		c.Server.Port = 31280
		c.Otel.Endpoint = "localhost:4317"
		c.Otel.TraceSampleRatio = 1
		return c
	}
	cases := []struct {
		name    string
		mutate  func(*appconfig.AppConfig)
		wantErr bool
	}{
		{"defaults", func(*appconfig.AppConfig) {}, false},
		{"no port", func(c *appconfig.AppConfig) { c.Server.Port = 0 }, true},
		{"dev proxy ok", func(c *appconfig.AppConfig) { c.Server.DevProxy = str("http://localhost:31281") }, false},
		{"dev proxy empty means off", func(c *appconfig.AppConfig) { c.Server.DevProxy = str("") }, false},
		{"dev proxy no scheme", func(c *appconfig.AppConfig) { c.Server.DevProxy = str("localhost:31281") }, true},
		{"otel on without endpoint", func(c *appconfig.AppConfig) { c.Otel.Enabled = true; c.Otel.Endpoint = "" }, true},
		{"otel off without endpoint", func(c *appconfig.AppConfig) { c.Otel.Endpoint = "" }, false},
		{"sample ratio above 1", func(c *appconfig.AppConfig) { c.Otel.TraceSampleRatio = 1.5 }, true},
		{"sample ratio below 0", func(c *appconfig.AppConfig) { c.Otel.TraceSampleRatio = -0.1 }, true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			c := ok()
			tc.mutate(c)
			if err := Validate(c); (err != nil) != tc.wantErr {
				t.Fatalf("Validate() error = %v, wantErr %v", err, tc.wantErr)
			}
		})
	}
}

func TestPath(t *testing.T) {
	t.Setenv(EnvVar, "")
	if _, err := Path(); err == nil {
		t.Fatal("want an error when CONFIG_FILE is unset")
	}
	t.Setenv(EnvVar, " configs/dev.pkl ")
	if p, err := Path(); err != nil || p != "configs/dev.pkl" {
		t.Fatalf("Path() = %q, %v", p, err)
	}
}
