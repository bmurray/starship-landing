// Code generated from Pkl module `starship.AppConfig`. DO NOT EDIT.
package appconfig

import (
	"context"

	"github.com/apple/pkl-go/pkl"
	"github.com/bmurray/starship-landing/internal/gen/otel"
)

// Starship Landing application configuration. Runtime files amend this module.
type AppConfig struct {
	Server Server `pkl:"server"`

	Otel otel.OtelConfig `pkl:"otel"`

	// Log level: debug, info, warn, error.
	LogLevel string `pkl:"logLevel"`
}

// LoadFromPath loads the pkl module at the given path and evaluates it into a AppConfig
func LoadFromPath(ctx context.Context, path string) (ret AppConfig, err error) {
	evaluator, err := pkl.NewEvaluator(ctx, pkl.PreconfiguredOptions)
	if err != nil {
		return ret, err
	}
	defer func() {
		cerr := evaluator.Close()
		if err == nil {
			err = cerr
		}
	}()
	ret, err = Load(ctx, evaluator, pkl.FileSource(path))
	return ret, err
}

// Load loads the pkl module at the given source and evaluates it with the given evaluator into a AppConfig
func Load(ctx context.Context, evaluator pkl.Evaluator, source *pkl.ModuleSource) (AppConfig, error) {
	var ret AppConfig
	err := evaluator.EvaluateModule(ctx, source, &ret)
	return ret, err
}
