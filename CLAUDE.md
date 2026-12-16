# Starship Landing

`github.com/bmurray/starship-landing`. A cinematic three.js browser game (`web/`,
Vite + React + TypeScript, built with bun) served by a small Go server that
embeds the build and exposes `GET /api/healthz`. No database, cache, object
store, auth, AI or secrets.

Stack: Go + Pkl backend, React/Vite/Bun frontend, deployed with Flux to
Kubernetes (Gateway API only, no Ingress; no ServiceAccount or Secret in the
Flux artifact). Read before changing anything:

- [docs/api.md](./docs/api.md): the HTTP surface (healthz, static serving, cache headers).

## Layout

```
cmd/starship-landing/   main.go (signal root ctx, reaper, config, otel, server); webfs*.go picks embed vs dev
internal/server/        ServeMux, SPA handler (spa.go), dev proxy to Vite, middleware
internal/config/        pkl-loader, CONFIG_FILE only
internal/otel/          optional OTLP gRPC traces/metrics/logs (off by default)
internal/gen/           Pkl codegen (committed; make gen)
config/                 Pkl schema: AppConfig.pkl, Otel.pkl (codegen); Deploy.pkl + deploy/{k8s,compose} (render only)
configs/                dev.pkl, dev-otel.pkl, e2e.pkl
deploy/home/            the one deploy target: home k3s, https://starship.bmurray.ca
web/                    the game; web/embed.go embeds web/dist (not under -tags dev)
e2e/smoke.sh            curl suite against a running server
```

## Commands

```
make dev            # Go on :31280 (-tags dev) proxying to Vite, configs/dev.pkl
make web-dev        # Vite on :31281
make dev-all        # otel-lgtm stack (Grafana :31283) + zellij layout devops/dev.kdl
make build          # web build, then bin/starship-landing with web/dist embedded
make gen            # Pkl -> Go (internal/gen); make pkl-resolve after PklProject changes
make test lint typecheck
make e2e            # BASE_URL=http://localhost:31280 by default
make deploy-render TARGET=home TAG=vX.Y.Z   # deploy/home/out + committed flux-starship-landing.yaml
make docker
```

Go packages are listed explicitly (`./cmd/... ./internal/... ./config/...`) and
vetted/tested with `-tags dev`, so they need no web build. `./web` only compiles
without the tag, after `bun run build`.

## Deploy

Tag `vX.Y.Z` on main: `release.yml` tests, pushes `ghcr.io/bmurray/starship-landing`
(amd64 + arm64) and the Flux artifact `oci://ghcr.io/bmurray/starship-landing-manifests`.
Cluster objects outside the artifact (ServiceAccount, ConfigMaps
`starship-landing-system` / `-config`) come from `k8s-tui run --config deploy/home/k8s-tui.pkl --cluster local`.
Never apply anything to a cluster from here: hand `deploy/home/out/*.yaml` and
`deploy/home/flux-starship-landing.yaml` to the cluster owner (home-k8s).

Pkl schema modules import codegen annotations as `@pkl.golang/go.pkl`; the
dependency must keep that exact name (pkl-loader resolves it by name). The
`pkl.golang` version in `config/PklProject` and `PKL_GO_PKG` in the Makefile move together.

## Pre-commit

`make lint`, `make typecheck`, `make test` must pass. Config is only ever loaded from `CONFIG_FILE`.
