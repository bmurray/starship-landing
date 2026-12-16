# Starship Landing — Makefile (see CHAD.md)

GO          ?= go
BUN         ?= bun
PKL         ?= pkl
PKL_GO_PKG  := package://pkg.pkl-lang.org/pkl-go/pkl.golang@0.15.0
CONFIG_FILE ?= ./configs/dev.pkl
VERSION     ?= $(shell git describe --tags --always --dirty 2>/dev/null || echo dev)
LDFLAGS     := -s -w -X main.version=$(VERSION)
APP         := starship-landing
IMAGE       ?= ghcr.io/bmurray/$(APP)
BASE_URL    ?= http://localhost:31280

# Explicit package list: web/node_modules can contain stray Go files that ./... would
# pick up. ./web (the embedded build) only exists without -tags dev, so the dev-tagged
# vet/test/build below leave it out; `make build` compiles it.
GO_PKGS     := ./cmd/... ./internal/... ./config/...
# Every schema module under config/ goes through Go codegen, except Deploy.pkl and
# config/deploy/** (k8s / compose schemas that are evaluated, not generated).
PKL_SCHEMAS := $(shell find config -name '*.pkl' -not -path 'config/deploy/*' -not -name 'Deploy.pkl' | sort)
# Deploy targets: every deploy/<target>/deploy.pkl (eks = Novega EKS).
TARGETS     := $(patsubst deploy/%/deploy.pkl,%,$(wildcard deploy/*/deploy.pkl))
TARGET      ?= $(firstword $(TARGETS))
GEN_STAMP   := internal/gen/.stamp
DEV_COMPOSE := deploy/compose.dev.yaml

.PHONY: all dev web-dev build web-build gen gen-force pkl-resolve pkl-eval deploy-render deploy-render-all \
        test test-go test-web e2e lint typecheck fmt clean \
        dev-stack-up dev-stack-down dev-stack-logs dev-all docker docker-push

all: build

## ---- development ----

# Go server with the Vite proxy (configs/dev.pkl sets server.devProxy).
# Open http://localhost:31280.
dev: $(GEN_STAMP)
	CONFIG_FILE=$(CONFIG_FILE) $(GO) run -tags dev ./cmd/$(APP)

# Vite dev server on :31281 (the Go server proxies to it).
web-dev: web/node_modules
	cd web && $(BUN) run dev

web/node_modules: web/package.json web/bun.lock
	cd web && $(BUN) install --frozen-lockfile
	@touch web/node_modules

## ---- Pkl ----

pkl-resolve:
	$(PKL) project resolve config
	$(PKL) project resolve configs
	$(PKL) project resolve deploy

# Pkl -> Go codegen into internal/gen (one package per module). Committed.
gen: $(GEN_STAMP)

$(GEN_STAMP): $(PKL_SCHEMAS) config/PklProject config/PklProject.deps.json
	$(PKL) run --project-dir config '$(PKL_GO_PKG)#/gen.pkl' -p projectDir=config -p moduleDir=config --output-path . -- $(PKL_SCHEMAS)
	@mkdir -p internal/gen && touch $(GEN_STAMP)

gen-force:
	rm -rf internal/gen
	$(MAKE) gen

# Evaluate a config against the schema (pkl CLI, same resolution as pkl-loader).
pkl-eval:
	$(PKL) eval --project-dir configs $(CONFIG_FILE)

# Render one deploy target into deploy/<target>/out: app config, Flux workload
# manifests, compose stack, and flux-<app>.yaml (also copied beside deploy.pkl,
# committed, for the cluster repo).
#   make deploy-render TARGET=eks TAG=v1.2.3
deploy-render:
	@test -f deploy/$(TARGET)/deploy.pkl || (echo "no deploy/$(TARGET)/deploy.pkl (targets: $(TARGETS))"; exit 1)
	rm -rf deploy/$(TARGET)/out/appconfig deploy/$(TARGET)/out/k8s deploy/$(TARGET)/out/compose deploy/$(TARGET)/out/flux
	$(PKL) eval --project-dir deploy -m deploy/$(TARGET)/out $(if $(TAG),-p tag=$(TAG),) deploy/$(TARGET)/deploy.pkl
	cp deploy/$(TARGET)/out/flux/flux-$(APP).yaml deploy/$(TARGET)/flux-$(APP).yaml
	@# The rendered app configs must load against the schema (evaluated from inside the configs project).
	@mkdir -p configs/local
	@for f in deploy/$(TARGET)/out/appconfig/*.pkl; do cp "$$f" configs/local/_verify.pkl; $(PKL) eval --project-dir configs configs/local/_verify.pkl >/dev/null && echo "ok $$f" || { rm -f configs/local/_verify.pkl; exit 1; }; done; rm -f configs/local/_verify.pkl
	@# Flux artifact rules (CHAD-DEPLOY.md "Flux safety checklist").
	@! grep -q '^kind: ServiceAccount' deploy/$(TARGET)/out/k8s/*.yaml || (echo "ServiceAccount in the Flux artifact"; exit 1)
	@! grep -q '^kind: Secret' deploy/$(TARGET)/out/k8s/*.yaml || (echo "Secret in the Flux artifact"; exit 1)
	@! grep -q '^kind: Ingress' deploy/$(TARGET)/out/k8s/*.yaml || (echo "Ingress in the Flux artifact (Gateway API only)"; exit 1)
	@echo "rendered deploy/$(TARGET)/out"

deploy-render-all:
	@for t in $(TARGETS); do $(MAKE) --no-print-directory deploy-render TARGET=$$t || exit 1; done

## ---- build ----

web-build: web/node_modules
	cd web && $(BUN) run build

build: web-build $(GEN_STAMP)
	CGO_ENABLED=0 $(GO) build -trimpath -ldflags '$(LDFLAGS)' -o bin/$(APP) ./cmd/$(APP)

## ---- quality ----

lint: $(GEN_STAMP) web/node_modules
	$(GO) vet -tags dev $(GO_PKGS)
	cd web && $(BUN) run lint

typecheck: $(GEN_STAMP) web/node_modules
	$(GO) build -tags dev $(GO_PKGS)
	cd web && $(BUN) run typecheck

fmt:
	gofmt -w ./cmd ./internal ./config ./web/embed.go

test: test-go test-web

test-go: $(GEN_STAMP)
	$(GO) test -race -tags dev $(GO_PKGS)

test-web: web/node_modules
	cd web && $(BUN) run test

# Curl-based end-to-end tests against a running production build (BASE_URL):
#   make build && CONFIG_FILE=configs/e2e.pkl ./bin/starship-landing & make e2e
e2e:
	BASE_URL=$(BASE_URL) ./e2e/smoke.sh

## ---- dev stack (otel-lgtm only: the app has no database, cache or object store) ----

# Starts the stack in the background and waits until it is healthy.
dev-stack-up:
	docker compose -f $(DEV_COMPOSE) up -d --wait

# One command to start working: healthy stack, then the whole dev environment in
# zellij (devops/dev.kdl). attach --create reattaches if the session already exists.
dev-all: dev-stack-up
	zellij --layout $(CURDIR)/devops/dev.kdl attach --create $(APP)-dev

dev-stack-down:
	docker compose -f $(DEV_COMPOSE) down

dev-stack-logs:
	docker compose -f $(DEV_COMPOSE) logs -f

## ---- containers ----

docker:
	docker build --build-arg VERSION=$(VERSION) -t $(IMAGE):$(VERSION) .

docker-push:
	docker buildx build --platform linux/amd64,linux/arm64 --build-arg VERSION=$(VERSION) -t $(IMAGE):$(VERSION) --push .

clean:
	rm -rf bin web/dist
