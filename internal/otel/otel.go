// Package otel wires OpenTelemetry traces, metrics and logs over OTLP gRPC.
// In Kubernetes the endpoint is the collector sidecar; locally it is the
// grafana/otel-lgtm container from the dev stack.
package otel

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/exporters/otlp/otlplog/otlploggrpc"
	"go.opentelemetry.io/otel/exporters/otlp/otlpmetric/otlpmetricgrpc"
	"go.opentelemetry.io/otel/exporters/otlp/otlptrace/otlptracegrpc"
	"go.opentelemetry.io/otel/log/global"
	"go.opentelemetry.io/otel/propagation"
	sdklog "go.opentelemetry.io/otel/sdk/log"
	sdkmetric "go.opentelemetry.io/otel/sdk/metric"
	"go.opentelemetry.io/otel/sdk/resource"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"

	gen "github.com/bmurray/starship-landing/internal/gen/otel"
)

// Telemetry holds the configured providers. Nil when telemetry is disabled.
type Telemetry struct {
	TracerProvider *sdktrace.TracerProvider
	MeterProvider  *sdkmetric.MeterProvider
	LoggerProvider *sdklog.LoggerProvider
}

// Setup initialises global providers. It returns nil, no-op shutdown when
// cfg.Enabled is false. Version is stamped as service.version.
func Setup(ctx context.Context, cfg gen.OtelConfig, version string) (*Telemetry, func(context.Context) error, error) {
	noop := func(context.Context) error { return nil }
	if !cfg.Enabled {
		return nil, noop, nil
	}

	res, err := buildResource(ctx, cfg, version)
	if err != nil {
		return nil, noop, fmt.Errorf("otel resource: %w", err)
	}

	var traceOpts []otlptracegrpc.Option
	var metricOpts []otlpmetricgrpc.Option
	var logOpts []otlploggrpc.Option
	traceOpts = append(traceOpts, otlptracegrpc.WithEndpoint(cfg.Endpoint))
	metricOpts = append(metricOpts, otlpmetricgrpc.WithEndpoint(cfg.Endpoint))
	logOpts = append(logOpts, otlploggrpc.WithEndpoint(cfg.Endpoint))
	if cfg.Insecure {
		traceOpts = append(traceOpts, otlptracegrpc.WithInsecure())
		metricOpts = append(metricOpts, otlpmetricgrpc.WithInsecure())
		logOpts = append(logOpts, otlploggrpc.WithInsecure())
	}

	traceExp, err := otlptracegrpc.New(ctx, traceOpts...)
	if err != nil {
		return nil, noop, fmt.Errorf("otel trace exporter: %w", err)
	}
	metricExp, err := otlpmetricgrpc.New(ctx, metricOpts...)
	if err != nil {
		return nil, noop, fmt.Errorf("otel metric exporter: %w", err)
	}
	logExp, err := otlploggrpc.New(ctx, logOpts...)
	if err != nil {
		return nil, noop, fmt.Errorf("otel log exporter: %w", err)
	}

	t := &Telemetry{
		TracerProvider: sdktrace.NewTracerProvider(
			sdktrace.WithBatcher(traceExp),
			sdktrace.WithResource(res),
			sdktrace.WithSampler(sdktrace.ParentBased(sdktrace.TraceIDRatioBased(cfg.TraceSampleRatio))),
		),
		MeterProvider: sdkmetric.NewMeterProvider(
			sdkmetric.WithResource(res),
			sdkmetric.WithReader(sdkmetric.NewPeriodicReader(metricExp,
				sdkmetric.WithInterval(time.Duration(cfg.MetricIntervalSeconds)*time.Second))),
		),
		LoggerProvider: sdklog.NewLoggerProvider(
			sdklog.WithResource(res),
			sdklog.WithProcessor(sdklog.NewBatchProcessor(logExp)),
		),
	}

	otel.SetTracerProvider(t.TracerProvider)
	otel.SetMeterProvider(t.MeterProvider)
	global.SetLoggerProvider(t.LoggerProvider)
	otel.SetTextMapPropagator(propagation.NewCompositeTextMapPropagator(propagation.TraceContext{}, propagation.Baggage{}))

	shutdown := func(ctx context.Context) error {
		return errors.Join(
			t.TracerProvider.Shutdown(ctx),
			t.MeterProvider.Shutdown(ctx),
			t.LoggerProvider.Shutdown(ctx),
		)
	}
	return t, shutdown, nil
}

// buildResource layers the resource attributes, later ones winning:
// SDK defaults, OTEL_RESOURCE_ATTRIBUTES (pod identity the platform injects),
// the Downward API files in cfg.PodInfoDir (file name = attribute key), then
// everything declared in Pkl.
func buildResource(ctx context.Context, cfg gen.OtelConfig, version string) (*resource.Resource, error) {
	res := resource.Default()
	if env, err := resource.New(ctx, resource.WithFromEnv()); err == nil {
		// Schemaless merges avoid conflicting schema URLs between layers.
		res, _ = resource.Merge(res, resource.NewSchemaless(env.Attributes()...))
	}
	if cfg.PodInfoDir != nil && *cfg.PodInfoDir != "" {
		attrs, err := podInfoAttributes(*cfg.PodInfoDir)
		if err != nil {
			return nil, err
		}
		res, _ = resource.Merge(res, resource.NewSchemaless(attrs...))
	}
	declared := []attribute.KeyValue{
		attribute.String("service.name", cfg.ServiceName),
		attribute.String("service.version", version),
		attribute.String("service.namespace", cfg.Tenant),
		attribute.String("deployment.environment.name", cfg.Environment),
		attribute.String("tenant.id", cfg.Tenant),
	}
	for k, v := range cfg.Attributes {
		declared = append(declared, attribute.String(k, v))
	}
	return resource.Merge(res, resource.NewSchemaless(declared...))
}

// podInfoAttributes reads a downwardAPI volume: one file per attribute, named
// after the key (k8s.pod.name, k8s.namespace.name, ...). Empty files are skipped.
func podInfoAttributes(dir string) ([]attribute.KeyValue, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, fmt.Errorf("podInfoDir %s: %w", dir, err)
	}
	var out []attribute.KeyValue
	for _, e := range entries {
		if e.IsDir() || strings.HasPrefix(e.Name(), ".") {
			continue // kubelet's ..data symlink and friends
		}
		b, err := os.ReadFile(filepath.Join(dir, e.Name()))
		if err != nil {
			continue
		}
		if v := strings.TrimSpace(string(b)); v != "" {
			out = append(out, attribute.String(e.Name(), v))
		}
	}
	return out, nil
}
