# Kubernetes deployments (follow-up to CHAD.md)

This document is the **cluster and deploy half** of [CHAD.md](./CHAD.md). Application code, Pkl *application* schema, Makefile, and CI image tags stay in CHAD. Everything here is how that app lands on **EKS + Flux** without baking secrets into git or the Flux artifact.

The deploy path must assume **AWS admin** on the target account. It must **not** assume `kubectl` is pointed at the correct cluster. Cluster objects that are not in the Flux OCI artifact are **written as YAML files** for a human to apply after they have verified context.

That tool is [k8s-tui](https://github.com/bmurray/k8s-tui), driven by a per-app pipeline at `deploy/k8s-tui.pkl`; see "Deploy tool: k8s-tui" below.

---

## Principles

1. **IRSA is required** for AWS (S3, Secrets Manager, RDS IAM auth). Static AWS keys in config are not a production path.
2. **Flux is the only in-cluster reconciler** for workload manifests. The artifact is the desired state: prune extras, no secrets, no live `kubectl patch`.
3. **ServiceAccounts (and IRSA bindings) are deploy-owned, never Flux-owned.** A Flux apply/reconcile replaces the whole SA object and will wipe an IRSA annotation the deploy script wrote. The OCI artifact must **not** include a `ServiceAccount` manifest. Deployments only *name* the SA (`serviceAccountName`).
4. **One ServiceAccount per app (namespace), shared by every Deployment** (API, worker, collector, migrate Job, …) unless there is a compelling isolation reason (different AWS permissions, untrusted plugin, etc.). Do not create one SA per pod by default.
5. **Secrets never go in git or the Flux OCI package.** ConfigMaps may, when they are non-secret structure (rarely). Environment-specific Pkl (`system.pkl`, customer `appconfig.pkl`) is **deploy-script output**, not the release artifact.
6. **No configuration in env; automated pass-down env is fine.** App config, secrets and settings come only from the Pkl file named by `CONFIG_FILE`. Credentials are selected in Pkl (see below), never through `AWS_ACCESS_KEY_ID` / `DB_PASSWORD` env injection. Env that the platform fills in automatically is allowed: Downward API `fieldRef`s (node name, pod IP, host IP, namespace, service account), `OTEL_RESOURCE_ATTRIBUTES` built from them, and the IRSA webhook's `AWS_ROLE_ARN` / `AWS_WEB_IDENTITY_TOKEN_FILE`.
7. **Pkl config directories in the pod are volume projections** — one directory, several sources — so `amends` and relative reads resolve.

---

## Kubernetes manifests from Pkl

Do **not** hand-write Deployment / Service / Gateway YAML as the source of truth. Render from Pkl using Apple’s published schemas.

| What | Package | Docs |
|------|---------|------|
| Core Kubernetes types | `package://pkg.pkl-lang.org/pkl-k8s/k8s@<newest>` | [pkl-k8s package docs](https://pkl-lang.org/package-docs/pkg.pkl-lang.org/pkl-k8s/k8s/current/index.html) · [apple/pkl-k8s](https://github.com/apple/pkl-k8s) |
| Gateway API (`Gateway`, `HTTPRoute`, `ReferenceGrant`, …) | `package://pkg.pkl-lang.org/pkl-pantry/k8s.networking.gateway@<newest>` | [k8s.networking.gateway](https://pkl-lang.org/package-docs/pkg.pkl-lang.org/pkl-pantry/k8s.networking.gateway/current/index.html) · [apple/pkl-pantry](https://github.com/apple/pkl-pantry) |
| Gateway API spec | — | [gateway-api.sigs.k8s.io](https://gateway-api.sigs.k8s.io/) |

`config/PklProject` (or `config/deploy/k8s/PklProject`) declares those dependencies. CHAD’s `config/deploy/k8s/` schemas import them. **Ingress is forbidden**; use Gateway API only.

### Cluster Gateway conventions (this platform)

Traefik is the Gateway controller. Listeners **must** use the Traefik container entrypoints, not 80/443:

| Protocol | Gateway `spec.listeners[].port` | Traefik entryPoint |
|----------|----------------------------------|--------------------|
| HTTP | **8000** | `web` |
| HTTPS | **8443** | `websecure` |

The NLB still publishes 80/443; Traefik maps them to 8000/8443. Listeners on 80/443 fail with `PortUnavailable` and HTTPRoutes stay `NotAllowedByListeners`.

TLS: `cert-manager.io/cluster-issuer: letsencrypt-prod` on the Gateway; terminate TLS with a named Secret per hostname. HTTP listener + HTTPRoute `RequestRedirect` (301 to https). Optional extra hostnames that 301 to the canonical host (e.g. `www.`).

Private images: Flux `Kustomization.spec.images` rewrites `ghcr.io/…` → ECR pull-through  
`ACCOUNT.dkr.ecr.REGION.amazonaws.com/ghcr/…`. The Pkl still pins `ghcr.io/…`; the **cluster** Flux file owns the rewrite.

### What belongs in the Flux OCI artifact

Baked in, versioned with `vX.Y.Z` (same tag family as the app image):

- Namespace (optional; deploy script may own this too if you prefer)
- Deployment(s), Service(s) — each Deployment sets `serviceAccountName` to the **shared** app SA
- Gateway + HTTPRoutes (and HTTPS redirect routes)
- Optional in-cluster Redis/Valkey **if** the deploy schema asked for it
- Optional OTel collector sidecar **if** monitoring is enabled
- RBAC **Role/RoleBinding** that *reference* the shared SA by name (not a Flux-owned SA)
- Resource requests and limits on every container
- `CONFIG_FILE` pointing at the projected Pkl entry file
- Volume **structure** for config projection (ConfigMap/Secret *names*, not secret values)
- Non-secret ConfigMaps only when they are truly the same in every environment (unusual)

**Not in the artifact:**

- **`ServiceAccount` objects** (Flux would replace them and destroy IRSA)
- AWS secret values, TLS private keys, bootstrap passwords
- `system.pkl` / customer `appconfig.pkl` (deploy script)
- IRSA role ARN / `eks.amazonaws.com/role-arn` (deploy script YAML)
- Flux `postBuild.substitute` for role ARNs — do not use
- Live `kubectl` from CI against a guessed kubecontext

---

## ServiceAccount and IRSA (deploy-owned)

Flux server-side apply **replaces** a ServiceAccount it manages. The next `vX.Y.Z` reconcile will drop annotations the deploy script added (`eks.amazonaws.com/role-arn`, and any extras). Therefore:

| Object | Owner |
|--------|--------|
| `ServiceAccount` + IRSA annotation | **Deploy script** → `deploy/out/serviceaccount.yaml` |
| IAM role + trust + policies | **Deploy script** (`iam`) |
| Deployments’ `serviceAccountName: <app>` | Flux artifact (string only) |

**One SA per application**, reused by API, workers, collectors, and migrate Jobs in that namespace. Split SAs only when the AWS permission sets must not overlap (document why in the deploy schema).

The deploy `iam` + `sa` steps emit the **full** ServiceAccount (name, namespace, `eks.amazonaws.com/role-arn`), not a strategic-merge patch onto a Flux SA. Apply that YAML after verifying kubecontext. Flux `prune` will not delete it if Flux never applied it.

Flux install on the cluster is a thin `OCIRepository` + `Kustomization` (semver, `secretRef: ghcr-auth`, `prune: true`, image rewrites). That YAML lives in the **cluster repo**, not in the app’s secret material.

---

## Credential selection (Pkl)

Every secret the app needs is a **`Credential`**, not a raw string, except where `Static` is explicitly chosen (dev only).

Pkl **must** emit a **discriminated union** in Go (pkl-go): an interface plus one struct per variant — **not** a single struct with every field optional. Build it with **modules**, not classes (CHAD.md, "Credentials and the one-of-many pattern"): one abstract module declares a `fixed type` discriminator, and each variant is its own module in `config/credential/` that `extends` it, with its own `@go.Package`. Consumers dispatch on `GetType()`, never a Go type switch.

```pkl
// config/credential/Credential.pkl
/// How the process obtains a secret. Never the secret itself, except Static.
@go.Package { name = "<module>/internal/gen/credential" }
abstract module <app>.credential.Credential

import "package://pkg.pkl-lang.org/pkl-go/pkl.golang@<ver>#/go.pkl"

/// Discriminator. Each implementation fixes it; configs cannot change it.
fixed type: String
```

Each variant follows the same shape. `K8sSecret.pkl` in full:

```pkl
// config/credential/K8sSecret.pkl
/// Kubernetes Secret projected as a directory: each data key is a file.
/// Read from disk, never through the Kubernetes API.
@go.Package { name = "<module>/internal/gen/credential/k8ssecret" }
module <app>.credential.K8sSecret

extends "Credential.pkl"

import "package://pkg.pkl-lang.org/pkl-go/pkl.golang@<ver>#/go.pkl"

fixed type = "k8s_secret"

/// Mount path of the projected Secret volume.
dir: String = "/var/run/secrets/app"

/// Secret data key, i.e. the filename under `dir`.
key: String
```

The other variants (header, `extends` and `@go.Package` as above; package name is the lowercased module name):

| Module | `type` | Properties | Use |
|--------|--------|------------|-----|
| `Static.pkl` | `static` | `value: String` | Dev only. Literal value. |
| `JsonFile.pkl` | `json_file` | `path: String` (absolute or `~/…`), `key: String` (top-level JSON key) | Dev only. Secrets kept outside the repo, e.g. `~/.config/secrets/<app>_dev.json`. |
| `K8sSecret.pkl` | `k8s_secret` | `dir: String = "/var/run/secrets/app"`, `key: String` | Cluster. Projected Secret file. |
| `AwsSecret.pkl` | `aws_secret` | `secretId: String` (name or ARN), `key: String?` (null returns the whole string), `region: String?`, `cacheTtlSeconds: UInt32 = 300` | Cluster. Secrets Manager KV via IRSA. |
| `AwsIRSA.pkl` | `aws_irsa` | `region: String?`, `roleArn: String?` | Cluster. AWS APIs that use IRSA directly (S3, Bedrock, RDS IAM). No `GetSecretValue`. |

Runtime configs pick a variant by importing its module:

```pkl
import "@schema/credential/K8sSecret.pkl"
import "@schema/credential/AwsIRSA.pkl"

password = new K8sSecret { key = "db-password" }
s3Credential = new AwsIRSA {}
```

Do not use an empty `Static` to mean "use the SDK default chain". Ask for it explicitly with `AwsIRSA`.

### Kubernetes: projected secrets dir

Same delivery model as OIDC:

`/var/run/secrets/kubernetes.io/serviceaccount/token`  
`/var/run/secrets/eks.amazonaws.com/serviceaccount/token`

App secrets are projected into a **fixed directory** (default `/var/run/secrets/app/`, `K8sSecret.dir`). Each Secret data key becomes a **file whose name is that key**. `K8sSecret.key` is that filename.

The k8s Pkl schema always adds this projected volume on the shared SA’s pods. The app never reads Secrets through the Kubernetes API, so no RBAC for Secrets is granted.

### AWS Secrets Manager: KV, not “a JSON object”

The Console/API model is a **secret with key/value pairs**. The deploy script writes KV pairs (multiple keys on **one named secret**). Runtime `AwsSecret` takes `secretId` + `key` and returns that value.

Do not document or implement this as “stuff a JSON object in SecretString and hope.” Lookup is **by key**.

### Caching (especially AWS)

Cache **the whole secret** by **secret name/ARN** (`secretId`), not by KV key.

- First `AwsSecret { secretId = "app/prod"; key = "ingest" }` → `GetSecretValue("app/prod")`, cache the KV map, return `ingest`.
- Later `key = "admin"` on the same `secretId` → **cache hit**, no second AWS call.

Invalidate after `cacheTtlSeconds` or on explicit refresh. `K8sSecret` / `JsonFile` may cache by path; AWS **must** key the cache on `secretId` only.

Runtime rules:

- `Static`: return `value`.
- `JsonFile`: expand `~`, read the file, parse JSON, return `key`.
- `K8sSecret`: read `<dir>/<key>`, trim trailing newlines.
- `AwsSecret`: IRSA SDK chain; cache by `secretId`; return `key` (or the whole string if `key` is null).
- `AwsIRSA`: SDK default chain (no Secrets Manager). Consumers build their AWS client from it.
- Production `system.pkl`: `AwsIRSA` for S3/RDS IAM; `AwsSecret` or `K8sSecret` for tokens. Never `Static` or `JsonFile`.

Go codegen for these modules is required (CHAD: `internal/gen/credential` plus `internal/gen/credential/<impl>`), with every implementation package blank-imported in `internal/config`.

---

## Pod layout: projected Pkl

One directory, several volume sources. Example mount `/config`:

```
/config/
  system.pkl          ← ConfigMap <app>-system     (deploy script)
  appconfig.pkl       ← ConfigMap <app>-config     (customer; amends system.pkl)
  rds-ca.pem          ← optional ConfigMap or same system CM

/var/run/secrets/app/              ← projected Secrets (like IRSA token dir)
  <key>               ← file named after the Secret data key (K8sSecret.key)
```

`CONFIG_FILE=/config/appconfig.pkl`

```pkl
// appconfig.pkl (customer ConfigMap)
amends "system.pkl"
// only customer overrides — may be empty
```

```pkl
// system.pkl (deploy script)
amends "@schema/AppConfig.pkl"
// RDS host, S3 bucket, AwsIRSA / AwsSecret references, in-cluster redis addr, …
```

Do **not** merge two ConfigMaps onto the same filename. `system.pkl` and `appconfig.pkl` are different keys. Use a **projected volume** (`projected.sources`) so both appear in one directory.

---

## `system.pkl` vs customer `appconfig.pkl`

| File | ConfigMap | Owner | Contents |
|------|-----------|--------|----------|
| `system.pkl` | `<app>-system` | **Deploy script** | Cluster facts: RDS endpoint, DB name, IAM DB user, S3 bucket/region, Redis Service DNS, OTel endpoints, `AwsIRSA` / `AwsSecret` *references* (ids/ARNs, never values) |
| `appconfig.pkl` | `<app>-config` | **Customer / operator** | Amends `system.pkl`. Empty stub is valid. Channels, extra providers, feature flags. |

Rules:

- The deploy script **always regenerates** `system.pkl` (and the system ConfigMap YAML) from AWS + schema defaults. That file is owned by automation.
- The deploy script **looks for** a customer ConfigMap / local `appconfig.pkl` stub:
  - If missing: write a **new stub** `amends "system.pkl"` plus any **new empty stubs** the schema now requires (commented or no-op blocks), and emit ConfigMap YAML.
  - If present: **never overwrite** the customer file. Optionally emit a *diff* or a separate `appconfig.stubs-needed.pkl` if the schema grew new fields they should consider.
- Flux must not prune these ConfigMaps if they are not in the OCI artifact (`prune` will delete unknown objects that *were* applied by the same Kustomization — keep them out of that Kustomization). They are applied (by a human) from deploy-script YAML, or a dedicated non-pruning path.

---

## Connecting to cluster OpenTelemetry

This platform has **one** shared stack in namespace `monitoring`. Apps do **not** send data to Grafana. They emit **traces**, **logs**, and **metrics** (counters and other instruments) into the three backends below. Operators look at [grafana.novega.ai](https://grafana.novega.ai).

There is **no** `otel-collector.monitoring` Service. Point at these ClusterIPs (plain HTTP/gRPC in-cluster; `insecure: true`):

| Signal | Backend | How to send |
|--------|---------|-------------|
| **Traces** | Tempo | OTLP gRPC `tempo.monitoring.svc.cluster.local:4317` (HTTP `:4318` also works) |
| **Logs** | Loki | OTLP HTTP `http://loki.monitoring.svc.cluster.local:3100/otlp` |
| **Metrics / counters** | Prometheus | Remote-write `http://prometheus.monitoring.svc.cluster.local:9090/api/v1/write` |

CHAD still applies in-process: `slog` → OTel logs, spans on the request path, **counters** (and histograms) for cost, rate limits, queue depth, etc. `Context` on every I/O. Customer / app identity is a resource attribute from Pkl (`service.name`, `service.namespace`, tenant id). Pod identity (`k8s.pod.name`, `k8s.namespace.name`, `k8s.node.name`, …) comes from the Downward API. The k8s schema sets env from `fieldRef`s and builds `OTEL_RESOURCE_ATTRIBUTES` from them (e.g. `K8S_NODE_NAME` ← `spec.nodeName`, then `k8s.node.name=$(K8S_NODE_NAME)`). It may also mount a `downwardAPI` volume whose file names are the attribute keys, pointed at by the telemetry config's `podInfoDir`. **A downwardAPI volume accepts only `metadata.*` fields.** `spec.nodeName`, `spec.serviceAccountName`, `status.podIP` and `status.hostIP` in a volume item are rejected by the API server, so they must be env. Attributes declared in Pkl win over both. OTel can be **disabled** in Pkl; when disabled, the sidecar is omitted.

### How the pod connects

Prefer an **OTel Collector sidecar** (same pattern as vibe-party), not three SDK exporters in Go:

```
app  --OTLP localhost:4317-->  sidecar  --traces-->  Tempo
                                |       --logs---->  Loki
                                |       --metrics->  Prometheus remote-write
```

When monitoring is enabled, the k8s Pkl schema adds the sidecar and a ConfigMap for collector YAML. `system.pkl` (deploy script) fills the three endpoints so they are not hardcoded in the Flux artifact if the cluster ever moves them.

Go: OTLP to `localhost` (or disable). Use the HTTP/Redis/SQL instrumentation libraries. Export **counters** with stable names and the same resource attributes as traces/logs so Grafana can join them.

Do **not** scrape app pods with Prometheus `kubernetes_sd` as the primary path. Remote-write (via sidecar) is how this cluster ingests app metrics.

### `system.pkl` (when OTel is on)

```pkl
otel {
  enabled = true
  tracesEndpoint  = "tempo.monitoring.svc.cluster.local:4317"
  logsEndpoint    = "http://loki.monitoring.svc.cluster.local:3100/otlp"
  metricsEndpoint = "http://prometheus.monitoring.svc.cluster.local:9090/api/v1/write"
}
```

Customer `appconfig.pkl` may leave this alone. The sidecar (or SDK) reads it from the projected config.

---

## Deploy tool: k8s-tui (AWS admin, YAML out)

"The deploy script" in this document is [github.com/bmurray/k8s-tui](https://github.com/bmurray/k8s-tui). Do not write a per-app `deploy.sh` or a new deploy tool; describe the app's needs as a k8s-tui pipeline, and add anything missing to k8s-tui itself so every app gets it. Install it with `go install github.com/bmurray/k8s-tui/cmd/k8s-tui@latest`; it needs the `pkl` CLI and named AWS profiles.

Assume: AWS credentials are admin (or equivalent) for the target account.  
Do **not** assume: current kubecontext is the production cluster. k8s-tui never runs `kubectl apply` and does not need `kubectl`. AWS changes (IAM, Secrets Manager, S3) happen only after confirming in the TUI, or with `run --apply`.

The pipeline lives at `deploy/k8s-tui.pkl` and amends the schema embedded in the binary:

```pkl
amends "@k8s-tui/Pipeline.pkl"

outputDir = "deploy/out"

app { name = "<app>"; namespace = "<app>"; serviceAccount = "<app>" }

steps {
  new MariaDBStep { name = "appdb"; dbUser = "<app>"; database = "<app>"; grants { "ALL ON <app>.*" } }
  new S3Step      { name = "uploads"; bucket = "<app>-uploads"; prefix = "uploads/" }
  new SecretsStep { name = "secrets"; secretId = "<app>/prod"; keys { "ingest"; "admin" } }
  new IAMStep {
    name = "iam"
    dependsOn { "appdb" }
    s3 { buckets { "<app>-uploads" } }
    secretsManager { secretIds { "<app>/prod" } }
  }
  new SAStep  { name = "sa"; dependsOn { "iam" } }
  new RDSCAStep { name = "rdsca" }
  new ConfigStubStep { name = "system"; dependsOn { "iam"; "uploads"; "appdb" }; sources { "system.pkl" } }
  new ConfigStubStep { name = "config"; sources { "appconfig.pkl" }; guard = true }
}
```

Step names become the ConfigMap suffix (`system` → `<app>-system`, `config` → `<app>-config`) and the property namespace `system.pkl` reads (`read?("prop:k8s_tui.iam.roleArn")`, `k8s_tui.uploads.bucket`, `k8s_tui.appdb.dbUser`). `guard = true` on the customer stub means it is created once and never overwritten.

Interactive, then headless:

```
k8s-tui --config deploy/k8s-tui.pkl                                     # pick profile + cluster, Write, Apply
k8s-tui run --config deploy/k8s-tui.pkl --cluster local --out deploy/out
k8s-tui run --config deploy/k8s-tui.pkl --profile prod --cluster <eks> --apply --yes
```

Output directory (`deploy/out/`, gitignored):

```
deploy/out/
  serviceaccount.yaml        # full SA + eks.amazonaws.com/role-arn (apply yourself)
  system-configmap.yaml      # ConfigMap <app>-system
  config-configmap.yaml      # ConfigMap <app>-config (stub, only if absent)
  rdsca-configmap.yaml       # RDS CA bundle
  appdb.sql                  # CREATE DATABASE + IAM DB user, for the DBA; never executed
```

The operator reviews, sets `kubectl config current-context`, then applies.

**First deploy order:** namespace → `deploy/out/*.yaml` → enable the Flux `Kustomization`. Pods that name a ServiceAccount which does not exist yet are rejected, so the SA must land before Flux creates any workloads.

### AWS Secrets Manager (`SecretsStep`)

- Use Secrets Manager **key/value** secrets: one **named secret**, many **keys**.
- `SecretsStep` creates/updates KV pairs (e.g. keys `ingest`, `admin` on secret `app/prod`); the TUI prompts for declared `keys`, and `generate` fills empty ones with random values without rotating existing ones. Runtime: `AwsSecret { secretId = "app/prod"; key = "ingest" }`.
- Create the secret if missing; update keys if present. Do not print values in logs.
- Local source: the step's `sourceDir` (e.g. `deploy/secrets/`, gitignored; filename = key). Values are never displayed.
- App-side cache is per **secret name**, so grouping keys on one secret is how you avoid extra `GetSecretValue` calls.

### IAM (`IAMStep`)

Idempotent create/update:

- OIDC trust for `system:serviceaccount:<namespace>:<sa>` on this cluster’s issuer
- Attach/update an inline or managed policy covering **exactly** what `system.pkl` needs, for example:
  - S3: bucket + prefix
  - `secretsmanager:GetSecretValue` on named secrets
  - `rds-db:connect` on `dbuser:<dbi-resource-id>/<iam-db-user>`
  - `bedrock:InvokeModel` and `bedrock:InvokeModelWithResponseStream` on the foundation models and inference profiles the configured Bedrock providers name (the Converse APIs authorize through these actions)
- Keep policy versions (AWS max 5)
- Export the role ARN for `SAStep` and `system.pkl`

The k8s / Flux schema must **not** emit a ServiceAccount and must **not** use `postBuild` for the ARN. `IAMStep` + `SAStep` write `serviceaccount.yaml` (full object). All pods share that one SA unless the schema records a split.

### Cluster service credentials

“Service credentials” means the IRSA role + trust policy, and any RDS IAM DB user SQL **printed** (not executed against a random database) for the DBA to run. `S3Step` creates a bucket only when it is part of this app and this account owns it. k8s-tui never creates RDS instances; `MariaDBStep` / `PostgresStep` pick an existing host and write SQL.

---

## Flux safety checklist

Before a `vX.Y.Z` manifests artifact is considered shippable:

- [ ] Rendered solely from Pkl + pkl-k8s + pantry Gateway types
- [ ] Gateway listeners 8000 / 8443; HTTP→HTTPS routes present
- [ ] No Secret manifests with `stringData` / `data` values
- [ ] **No ServiceAccount** in the rendered Flux artifact (Deployments only set `serviceAccountName`)
- [ ] Shared SA (`deploy/out/serviceaccount.yaml`) applied before the Kustomization is first enabled
- [ ] One shared SA name for all app pods unless a documented split exists
- [ ] Images are `ghcr.io/…`; cluster Flux file rewrites to ECR pull-through
- [ ] `CONFIG_FILE` set; config volume is **projected**
- [ ] Resource requests/limits set
- [ ] Sidecars (OTel, etc.) only when the deploy schema enabled them; sidecar fans out to Tempo / Loki / Prometheus as above
- [ ] `prune: true` on the cluster Kustomization; customer ConfigMaps **not** owned by that Kustomization

Cluster repo (example):

```yaml
apiVersion: source.toolkit.fluxcd.io/v1
kind: OCIRepository
metadata:
  name: example
  namespace: flux-system
spec:
  interval: 5m
  url: oci://ghcr.io/<org>/<app>-manifests
  ref:
    semver: ">=0.1.0"
  secretRef:
    name: ghcr-auth
---
apiVersion: kustomize.toolkit.fluxcd.io/v1
kind: Kustomization
metadata:
  name: example
  namespace: flux-system
spec:
  interval: 10m
  prune: true
  wait: true
  path: ./
  sourceRef:
    kind: OCIRepository
    name: example
  images:
    - name: ghcr.io/<org>/<app>
      newName: <account>.dkr.ecr.<region>.amazonaws.com/ghcr/<org>/<app>
```

---

## File layout addendum (deploy)

Extends CHAD’s tree:

```
config/
├── AppConfig.pkl
├── credential/                 # abstract Credential.pkl + one module each: Static, JsonFile, K8sSecret, AwsSecret, AwsIRSA
├── Deploy.pkl
└── deploy/
    ├── k8s/                    # pkl-k8s + pantry Gateway schemas
    └── compose/
deploy/                         # NOT in Flux OCI
├── k8s-tui.pkl                 # k8s-tui pipeline; AWS admin; writes YAML; no kubectl apply
├── system.pkl                  # read by the `system` ConfigStubStep (k8s_tui.* props)
├── appconfig.pkl               # customer stub for the guarded `config` step
├── secrets/                    # gitignored SecretsStep sourceDir
└── out/                        # gitignored rendered ConfigMap / SA YAML
```

Release workflow still pushes **only** the Pkl-rendered workload manifests as `oci://ghcr.io/…/<app>-manifests:<semver>`.

---

## Relation to CHAD.md

| CHAD.md | This document |
|---------|----------------|
| App schema, codegen, `CONFIG_FILE` | How that file is mounted and layered (`system.pkl` / `appconfig.pkl`) |
| “k8s from Pkl, Gateway not Ingress” | Concrete packages, listener ports, Flux OCI, no secrets in artifact |
| Redis optional, DB outside cluster | `system.pkl` points at RDS + IRSA; IAM `rds-db:connect` |
| GitHub `vX.Y.Z` images | Cluster Flux image rewrite; **SA + IRSA entirely from deploy `out/`** (Flux must not own the SA) |

k8s-tui must keep these guarantees: an explicit AWS profile and cluster for every run, a reviewable view of what will change, and no AWS change until confirmed (or `run --apply`). It is the source of truth for AWS mutations and deploy file output; it never touches the cluster.
