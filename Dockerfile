# syntax=docker/dockerfile:1.7
ARG GO_VERSION=1.27.5
ARG PKL_VERSION=0.33.1
# Same as mise.toml.
ARG BUN_VERSION=1.4.5

# ---- web ----
FROM --platform=$BUILDPLATFORM oven/bun:${BUN_VERSION} AS web
WORKDIR /src/web
COPY web/package.json web/bun.lock ./
RUN bun install --frozen-lockfile
COPY web/ ./
RUN bun run build

# ---- go ----
# Cross-compiles on the build platform (CGO off), so arm64 builds need no emulation.
FROM --platform=$BUILDPLATFORM golang:${GO_VERSION} AS build
ARG VERSION=dev
ARG TARGETOS TARGETARCH
WORKDIR /src
COPY go.mod go.sum ./
RUN --mount=type=cache,target=/go/pkg/mod go mod download
COPY . .
COPY --from=web /src/web/dist ./web/dist
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 GOOS=${TARGETOS} GOARCH=${TARGETARCH} \
    go build -trimpath -ldflags "-s -w -X main.version=${VERSION}" -o /out/starship-landing ./cmd/starship-landing

# pkl CLI: required to evaluate .pkl configs at runtime (not needed for .pklbin).
FROM debian:trixie-slim AS pkl
ARG PKL_VERSION
ARG TARGETARCH
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates jq && rm -rf /var/lib/apt/lists/*
RUN case "${TARGETARCH}" in amd64) a=linux-amd64 ;; arm64) a=linux-aarch64 ;; *) echo "unsupported arch ${TARGETARCH}" && exit 1 ;; esac && \
    curl -fsSL -o /pkl "https://github.com/apple/pkl/releases/download/${PKL_VERSION}/pkl-${a}" && chmod +x /pkl
# Pre-fill the package cache with every package:// dependency of the embedded
# schema (config/PklProject.deps.json), so startup needs no network and the pod
# no writable cache: pkl-loader reads ~/.pkl/cache.
COPY config/PklProject.deps.json /tmp/deps.json
RUN jq -r '.resolvedDependencies[] | select(.type == "remote") | .uri | sub("^projectpackage"; "package")' /tmp/deps.json | \
      xargs /pkl download-package --cache-dir /pkl-cache

# ---- runtime ----
FROM gcr.io/distroless/cc-debian13:nonroot
COPY --from=pkl /pkl /usr/local/bin/pkl
COPY --from=pkl /pkl-cache /home/nonroot/.pkl/cache
COPY --from=build /out/starship-landing /usr/local/bin/starship-landing
ENV CONFIG_FILE=/config/appconfig.pkl
EXPOSE 31280
# Numeric, so the kubelet can verify runAsNonRoot (distroless nonroot = 65532).
USER 65532:65532
ENTRYPOINT ["/usr/local/bin/starship-landing"]
