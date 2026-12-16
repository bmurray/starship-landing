// Code generated from Pkl module `starship.OtelConfig`. DO NOT EDIT.
package otel

import (
	"context"

	"github.com/apple/pkl-go/pkl"
)

// OpenTelemetry: traces, metrics and logs over OTLP gRPC to the collector
// sidecar (Kubernetes) or the otel-lgtm container of the dev stack. Off by default.
type OtelConfig struct {
	Enabled bool `pkl:"enabled"`

	// OTLP gRPC endpoint (host:port). In-cluster this is the collector sidecar on
	// localhost:4317; in dev it is the otel-lgtm container (`make dev-stack-up`).
	Endpoint string `pkl:"endpoint"`

	Insecure bool `pkl:"insecure"`

	ServiceName string `pkl:"serviceName"`

	// Customer / tenant this instance serves. Attached to every signal.
	Tenant string `pkl:"tenant"`

	// Deployment environment resource attribute.
	Environment string `pkl:"environment"`

	// Directory of Downward API files whose names are resource attribute keys
	// (k8s.pod.name, k8s.namespace.name, ...). The k8s schema mounts it; null
	// reads nothing. The platform may also inject OTEL_RESOURCE_ATTRIBUTES.
	PodInfoDir *string `pkl:"podInfoDir"`

	// Extra resource attributes. These win over podInfoDir and the environment.
	Attributes map[string]string `pkl:"attributes"`

	// Trace sampling ratio (0.0 = none, 1.0 = all).
	TraceSampleRatio float64 `pkl:"traceSampleRatio"`

	// Metric export interval in seconds.
	MetricIntervalSeconds uint16 `pkl:"metricIntervalSeconds"`
}

// LoadFromPath loads the pkl module at the given path and evaluates it into a OtelConfig
func LoadFromPath(ctx context.Context, path string) (ret OtelConfig, err error) {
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

// Load loads the pkl module at the given source and evaluates it with the given evaluator into a OtelConfig
func Load(ctx context.Context, evaluator pkl.Evaluator, source *pkl.ModuleSource) (OtelConfig, error) {
	var ret OtelConfig
	err := evaluator.EvaluateModule(ctx, source, &ret)
	return ret, err
}
