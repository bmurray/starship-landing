# Tech stack details

Kubernetes / Flux / IRSA / deploy-script rules: **[CHAD-DEPLOY.md](./CHAD-DEPLOY.md)**.

## Versions
Always use the newest release of everything: Go, Bun, Node, Pkl, pkl-go, Go modules, npm packages, container base images, GitHub Actions, Helm charts, cluster add-ons. Check what is current when adding a dependency; never pick a version from memory or copy one from an older project.
A version stays put only when it is explicitly pinned, and every pin carries a comment saying why and what would let us lift it.
Be opportunistic about updating. Whenever you touch a project, check its toolchain and dependencies, and bump anything out of date as its own commit, separate from the feature work, with the build and tests passing. Do not let a project drift because nobody asked.


## Backend
A makefile should be generated and maintained that includes targets for dev, and building. Eg, make dev will build and run the backend server. make web-dev will run a version of any frontend code, eg, bun run start.
Backend servers will use Go, and should be run on the latest version of Go available. 
We should prioritize using the minimum number of external packages. When picking an external package, we should prioritize github stars and activity of the project. 
Configuration is all done in Pkl (pkl-lang from Apple). Projects should have a config directory with a PklProject file inside them. These configurations should have all the trappings to do Codegen for Golang. Those generated files should be output to internal/gen/package, one package per file. Not all files require codegen, such as deployment files that are also using Pkl to generate K8s deployment files. Codegen files should be committed and only regenerated as configuration information is changed. 
Generate Go code with the Pkl-based generator from the pkl-go package: `pkl run 'package://pkg.pkl-lang.org/pkl-go/pkl.golang@<ver>#/gen.pkl' -p projectDir=config -p moduleDir=config --output-path . -- <schema modules>`. Never use the older `pkl-gen-go` binary. The command lives behind `make gen`, which keeps the package URI in one Makefile variable (`PKL_GO_PKG`), passes every schema module under `config/` except `config/deploy/` (a `find`, not a hand-kept list), and reruns only when a schema, `PklProject`, or `PklProject.deps.json` changes. The `pkl.golang` version in the Makefile must be the same one `config/PklProject` depends on; bump both together and run `pkl project resolve config` afterward.
Configuration should be loaded from pklbin files, pkl, json, or yaml files, in that order. It should detect the file type, and use the appropriate loader.
Always load configuration with [github.com/bmurray/pkl-loader](https://github.com/bmurray/pkl-loader); never write a loader of our own or call the pkl-go evaluator directly. The schema package is embedded in the binary (`config/embed.go`: `//go:embed` every schema `.pkl` file, including subdirectories, plus `PklProject` and `PklProject.deps.json`), so runtime configs `amends "@schema/AppConfig.pkl"` with no project on disk. `internal/config` is the only caller: `pklloader.Load[appconfig.AppConfig](ctx, path, pklloader.WithSchema(config.SchemaFS))`, with `path` taken from `CONFIG_FILE`. Improvements to loading belong in pkl-loader, not in the application.
In many cases, we will have options for configuring one of many different options with Pkl (credentials, pub/sub, queues, rate-limit stores, AI providers). Use the abstract-module pattern described in "Credentials and the one-of-many pattern" below: never an open class with subclasses.
Monitoring and visibility should be using OpenTelemetry. Logs should be sent through the built in golang slog logger, but transported to otel. Traces and Metrics (especially counters) should also be created in sensible locations. How pods connect to the cluster stack (Tempo, Loki, Prometheus) is in [CHAD-DEPLOY.md](./CHAD-DEPLOY.md). As such, everything should have Context drilled down through the call stack to keep trace spans consistent. This should be configured with Pkl, and can be optionally disabled. HTTP, Redis, and SQL otel libraries should be used as well to trace them.
The applications may be run on several customers. As such, OpenTelemetry logs should be tagged per customer, which will be configured in Pkl. 
Everywhere that accepts a context.Context, should. Eg, all http calls like http.NewRequest should use the http.NewRequestWithContext. Or sql should use the ExecContext, etc. context.Background should never be used unless needed. The root context in main should derive from the signal package to handle graceful shutdowns via standard signals, like SigInt.
The backend will be run inside a container, and may spawn subprocesses. As such, it must reap child processes. 
No configuration comes from environment variables. App config, secrets and settings go only through the Pkl file named by `CONFIG_FILE`, which is the one configuration env var. Environment variables that the platform fills in automatically are fine and expected:
- Downward API fields: pod name, namespace, node name, pod IP, host IP, service account.
- `OTEL_RESOURCE_ATTRIBUTES`, generated by the k8s schema from those fields. It never carries hand-set values; `service.name`, environment and tenant come from Pkl.
- The EKS IRSA webhook's `AWS_ROLE_ARN` / `AWS_WEB_IDENTITY_TOKEN_FILE`, read by the AWS SDK.
- Other values injected by automation rather than chosen by an operator.

A `downwardAPI` *volume* accepts only `metadata.*` fields (name, namespace, uid, labels, annotations). `spec.nodeName`, `spec.serviceAccountName`, `status.podIP` and `status.hostIP` are rejected there by the API server and must come in as env via `valueFrom.fieldRef`. For example, set `K8S_NODE_NAME` from `spec.nodeName` and `OTEL_RESOURCE_ATTRIBUTES=k8s.node.name=$(K8S_NODE_NAME)`. Pod-identity attributes may also come from a downwardAPI volume the Pkl telemetry config points at (`podInfoDir`; each file name is a resource attribute key), for `metadata.*` fields only. Attributes declared in Pkl always override the environment.
In development, the go server should proxy non-handled requests to another endpoint. Eg, to a react dev server. In production, we should use the go embed to embed the files. Ensure SPA index.html fallback exists.
HTTP handlers should use the built in http.ServeMux, using the modern path matching and method matching. Eg, mux.HandleFunc("GET /something/{abc}", ...).
Websockets have special requirements. We will use coder/websockets in Go. No specific paths should be created for websocket endpoints, but standard GET endpoints should optionally respond to websockets when a Upgrade header is present. Eg, to get projects, one can GET /projects, and they will get standard CRUD responses. But if they were to GET /projects with an Upgrade header, they will get active websocket data, including change notifications.
Websockets are for interactive elements, where the client sends messages back over the same connection (chat, collaborative editing, live controls). When the client only watches status and never pushes anything back (status pages, job progress, change feeds, notifications), use Server-Sent Events instead.
SSE follows the same rule as websockets: no separate paths. The bare GET endpoint streams `text/event-stream` when the request's `Accept` header asks for it. Eg, GET /jobs/123 returns the job as JSON; GET /jobs/123 with `Accept: text/event-stream` returns the job's current state as the first event, then every change. One handler decides per request: an `Upgrade` header gets a websocket, `Accept: text/event-stream` gets SSE, anything else gets the plain response. The stream and the plain response use the same JSON body shape.
Use the standard library for SSE (`http.ResponseController` to flush); no SSE package. Every event carries an `id` so a reconnecting `EventSource` can resume with `Last-Event-ID`. Send a comment heartbeat often enough to keep proxies and the Gateway from closing an idle stream, end the stream when the request context is cancelled, and feed it from the same pub/sub as the websocket change notifications. The frontend uses the browser's `EventSource`.
A pub/sub system should be created that supports 2 interfaces depending on the configuration. One implementation should support in-process pub/sub. The other should support redis/valkey pub/sub. Leave options to allow for future expansion with Kafka or other providers. 
Work queues should have their own interface like pub/sub does. One implementation should support in-process queues. One should support redis/valkey. Both of these should support multiple producers and multiple consumers. Queues will deliver to the first listening, and only one at a time. 
We will be using many different AI implementations. Each is its own provider module (`config/ai/Provider.pkl` plus one module per implementation, the one-of-many pattern below):
- **Anthropic**: the Claude API.
- **OpenAI**: the OpenAI API and anything OpenAI-compatible (vLLM, hosted APIs), with a configurable endpoint.
- **Ollama**: Ollama's native API (`/api/chat`), not its OpenAI-compatible endpoint, so we can set the context window, keep-alive, and thinking switch.
- **Bedrock**: Amazon Bedrock through the Converse API, so one implementation covers Claude and every other Bedrock model. It authenticates with the pod's IRSA role (an `AwsIRSA` credential, never static keys) and takes a region and model or inference-profile ID.
All of them should support tool calls. It should store messages, including tool calls, into the main database. We should be able to configure multiple providers via Pkl as a Listing. We should be able to change model and endpoint in the config. In the backend, we should be able to switch which configuration is used via runtime configuration in the database. 
Costing is critical. As part of our AI API PKL config, we should include costs based on input/output tokens. These cost controls should be logged, giving us active spend. We should also be able to configure, in runtime via the database, the total amount of allowed spend per config. We should be able to configure a config priority, that allows us to use an expensive model until credit runs out, then switch back to a cheaper one. That order should be runtime configurable along with our spend limits. Eg, use Claude Opus until credit runs out, then switch to Claude on Bedrock or a cheaper hosted Ollama.
All costing should be added as a metric for OpenTelemetry.
Rate limiting should implement a leaky bucket method, and should allow us to select how we store the rate limits. Just like pub/sub and queues, we should allow various options. Specifically, in-process, redis, or database. They should use the GCRA algorithm. 
Database should be MySQL/MariaDB and use the built-in sql package in Golang. 
Permanent file storage should be in an S3 compatible endpoint.

### PKL configurations
The config directory is the schema for configuring the application. A file called AppConfig.pkl is the main configuration schema for the application.
A subfolder called deploy should also be added, that includes deployment files that wont be codegen. 
Inside deploy, a subfolder called k8s should include a schema for deploying the application on kubernetes. Apple has Pkl schemas for k8s, as well as k8s gateway found in pkl-pantry.
Also inside deploy, a subfolder called compose should also be created that includes a schema for docker compose. 
In the main config dir, a file called Deploy.pkl should be a schema that uses the other files, both the AppConfig, k8s, and compose files, and outputs them to independent files. All application configuration files should be output to appconfig/XYZ.{pkl,pklbin}. Kubernetes files to k8s/XYZ.yaml. Compose to compose/XYZ.yaml. 
The idea is that the deployment server will import the Deploy.pkl, set the config options like database credentials (references only, never secret values; see CHAD-DEPLOY.md), endpoints, options like using Redis vs in process queues/pubsub, etc. The deploy.pkl should work out of the box with sane defaults and only ultra-minimal requirements. See Production Deployments for some important parts of the config.

### Credentials and the one-of-many pattern

Every secret the application needs (database passwords, API keys, S3 secret keys, OIDC client secrets) is a `Credential`, never a raw `String`. A credential describes how the process obtains the secret, not the secret itself. Only `Static` carries a literal value, and it is for development only. The Go side resolves credentials once at startup through a single resolver (`internal/credential`) and never logs the values.

Pkl must generate a discriminated union in Go: an interface plus one struct per variant, never one struct with every field optional. Do this with modules, not classes or subclasses:

- An abstract module declares the shape and a `fixed type: String` discriminator. `config/credential/Credential.pkl` is `abstract module <app>.credential.Credential`.
- Each implementation is its own module in the same directory. It `extends` the abstract module, fixes `type`, and adds its own properties:
  - `Static.pkl`: `type = "static"`, `value`. Dev only.
  - `JsonFile.pkl`: `type = "json_file"`, `path`, `key`. One key of a JSON file outside the repo. Dev only.
  - `K8sSecret.pkl`: `type = "k8s_secret"`, `dir`, `key`. A Secret projected as files; read from disk, never through the Kubernetes API.
  - `AwsSecret.pkl`: `type = "aws_secret"`, `secretId`, `key`, `region`, `cacheTtlSeconds`. Secrets Manager key/value via IRSA.
  - `AwsIRSA.pkl`: `type = "aws_irsa"`, `region`, `roleArn`. AWS APIs called directly with the pod's IRSA role (S3, Bedrock, RDS IAM).
- Every module has its own `@go.Package`. pkl-go emits the interface in `internal/gen/<concept>` and one package per implementation in `internal/gen/<concept>/<impl>`. Blank-import every implementation package in `internal/config` so decoding can resolve the `type` discriminator.
- Consumers dispatch on `GetType()` and then assert the implementation interface. Never use
  a Go type switch on the generated interfaces: they are interfaces, their method sets nest
  (every AI provider has `GetEndpoint`; a bare `InProcess` adds no methods at all), so the
  first case matches configs of other types and the wrong backend is built silently.
- Runtime configs choose an implementation with `import "@schema/credential/Static.pkl"` and `password = new Static { value = "..." }`.

Use the same pattern for every "choose one backend" setting: pub/sub, queues, rate-limit stores, AI providers, embedding providers. Shared sub-config such as a Redis connection is a plain module (`RedisConnection.pkl`) imported by each implementation that needs it. Local overrides live in gitignored `configs/*.local.pkl` beside the file they amend; the loader mounts configs by basename, so `amends "dev.pkl"` works and `amends "../x.pkl"` does not.

CHAD-DEPLOY.md "Credential selection" has the full property list for each kind and explains how deployments pick which one to use.

## Frontend
Frontend code should be in React unless otherwise specified. All javascript should be compiled from TypeScript.
Styling should be done with modern CSS. We should not rely on styling libraries ever. 

### React
React should be in Typescript, from Vite using Bun. All commands should use bun, and never npm/node. 
Data should always be validated using Zod. We should always use types over interfaces, and use Zod's z.infer to create types that need to be parsed. 
All fetch requests should go through tanstack query. Specifically, useQuery and useMutation. Keys should be enforced in the fetch function. Eg, func(x: { queryKey: ['key', string]}) {}
Routing should use react router with the dom router. 
useEffect should be avoided unless necessary. 
useCallback and useMemo should be used frequently, especially to avoid state and re-renders.
If there is something we need to be watching, eg, status pages, then we should use SSE (or a websocket, if the page also sends messages) and not spin a query. 


## Documentation and Testing

All API endpoints should be documented. What their purpose is, input values, and expected output values. 
End to end test suites should be created that allow us to test changes in a CI/CD pipeline. Extreme coverage is not required, but we need to test everything in the documentation. 
It is critical to write 100% coverage tests over complex logic. Eg, tracking token usage and overflow logic for AI API calls. 
The full test suite should run go tests, bun tests, and any secondary testing we use. Eg, end to end testing may use Curl or Playwright to handle test suites. 

## Deployment

Deployment should be optimized for running in containers. Docker or runc. 
Github actions should be created. The full CI suite (go build/vet/test, codegen drift check, frontend lint/typecheck/test/build, e2e) runs on every pull request to main, and passing it is a required check to merge. If a repository does not enforce pull requests, the same suite runs on every push to main instead. It also runs on manual dispatch. 
The Pkl schema is not published as a package. It is embedded in the binary (pkl-loader) and config files resolve `@schema` against it, so a release of the binary is a release of its schema: there is no config@X.Y.Z tag or config release pipeline. 
When vX.Y.Z is tagged, a full test should occur, and build to docker image(s). Eg, we may need a worker, so that would build to a second image. We should always build linux amd64 and linux arm64 images. 
These releases should only happen on the main branch and never on side branches. 

### Development Deployments

A compose file should be created that brings up a minimal stack used for testing and running. It can be called with a make dev-stack-up, and brought down with dev-stack-down.
It should contain a mariadb, redis, Minio, and opentelemetry set of containers. OpenTelemetry should use Grafana with Prometheus, Loki, and Tempo. 
- `make dev-stack-up` starts the development stack in the background and waits until it is healthy: `docker compose up -d --wait`. Every service in the dev compose file has a healthcheck so `--wait` means ready.
- `make dev-stack-down` stops it (`docker compose down`). `make dev-stack-logs` follows its logs (`docker compose logs -f`).
- `make dev-all` is the one command to start working: it runs `dev-stack-up`, then `migrate` if the project has one, then opens the whole dev environment in zellij with `zellij --layout $(CURDIR)/devops/dev.kdl attach --create <app>-dev`. `attach --create` reattaches to the session if it is already running instead of starting a second one.
- The layout lives in `devops/dev.kdl`. Every long-running process gets its own named pane that runs a make target, so each one can be restarted on its own: `web` (`make web-dev`), `stack` (`make dev-stack-logs`), `api` (`make dev`), plus one per extra process such as a worker (`make worker`), and a free `shell` pane with focus. Keep zellij's tab bar and status bar. Standard arrangement:

```kdl
// <app> interactive dev stack. Launch: make dev-all
// (dev-all brings the compose stack up healthy and migrates first.)
layout {
    pane size=1 borderless=true {
        plugin location="zellij:tab-bar"
    }
    pane split_direction="vertical" {
        // Left: frontend + stack logs + free shell
        pane {
            pane split_direction="horizontal" size="70%" {
                pane name="web" {
                    command "make"
                    args "web-dev"
                }
                pane name="stack" {
                    command "make"
                    args "dev-stack-logs"
                }
            }
            pane name="shell" size="30%" focus=true
        }
        // Right: API server, plus a pane per extra process (worker, ...)
        pane split_direction="horizontal" {
            pane name="api" {
                command "make"
                args "dev"
            }
            // pane name="worker" {
            //     command "make"
            //     args "worker"
            // }
        }
    }
    pane size=1 borderless=true {
        plugin location="zellij:status-bar"
    }
}
```

### Production Deployments

The k8s configuration should create all resources needed, with the exception of secrets, the ServiceAccount, and the environment-specific config ConfigMaps. Those are written by the deploy script; see CHAD-DEPLOY.md. No configuration goes in env vars: `CONFIG_FILE` is the only one that carries configuration. Automated pass-down env (Downward API `fieldRef`s, `OTEL_RESOURCE_ATTRIBUTES`, IRSA webhook vars) is fine; see Backend. The deploy.pkl should pass down options for the stack, and deploy services as needed. Eg, if we want to deploy redis, then the k8s stack should deploy a redis pod and point the configuration to that redis pod. 
The MySQL/MariaDB database will live outside of Kubernetes, and will be configured to point at that server.
If OpenTelemetry is enabled, an OpenTelemetry collector sidecar should be included. 
We will use the Gateway API and not ingress. 
We will have a list of domain names that the application is to listen on. We should match each of those with redirects from the HTTP version to HTTPS. 
We can optionally have a list of domains to domain mappings to redirect traffic to other domains. Eg, www.example.com to example.com. 
Pods should have resource limits and requests.

## File Layout

```
project/
├── CLAUDE.md
├── Makefile
├── Dockerfile
├── go.mod
├── go.sum
├── cmd/
│   └── <app>/
│       └── main.go                  # Application entrypoint
├── internal/
│   ├── gen/                         # Pkl codegen output (one package per file)
│   │   └── appconfig/
│   ├── server/                      # HTTP server, mux setup, SPA fallback, dev proxy
│   ├── handler/                     # HTTP handlers (REST + websocket upgrade + SSE)
│   ├── middleware/                  # Rate limiting, otel, auth, etc.
│   ├── pubsub/                      # Pub/sub interface + in-process and redis implementations
│   ├── queue/                       # Work queue interface + in-process and redis implementations
│   ├── ratelimit/                   # GCRA rate limiter interface + backends
│   ├── ai/                          # AI provider abstraction, tool calls, token costing
│   ├── db/                          # Database access (MySQL/MariaDB via database/sql)
│   ├── storage/                     # S3-compatible file storage
│   ├── otel/                        # OpenTelemetry setup (logs, traces, metrics)
│   └── config/                      # Config loader (pklbin > pkl > json > yaml)
├── config/
│   ├── PklProject
│   ├── PklProject.deps.json
│   ├── AppConfig.pkl                # Main application config schema
│   ├── Deploy.pkl                   # Orchestrates outputs for appconfig, k8s, compose
│   └── deploy/
│       ├── k8s/                     # Pkl schemas for Kubernetes (Gateway API, sidecars, etc.)
│       └── compose/                 # Pkl schemas for Docker Compose
├── web/                             # React frontend (Vite + Bun + TypeScript)
│   ├── package.json
│   ├── bun.lock
│   ├── tsconfig.json
│   ├── vite.config.ts
│   ├── index.html
│   ├── public/
│   └── src/
│       ├── main.tsx
│       ├── App.tsx
│       ├── routes/                  # React Router route components
│       ├── components/              # Shared UI components
│       ├── hooks/                   # Custom hooks (tanstack query wrappers, websockets, EventSource)
│       ├── api/                     # Fetch functions with enforced query keys
│       ├── schemas/                 # Zod schemas and inferred types
│       └── styles/                  # CSS files
├── .github/
│   └── workflows/
│       ├── ci.yml                   # Full suite on PRs to main (required), or pushes to main if PRs aren't enforced
│       └── release.yml              # Build + push Docker images on vX.Y.Z tags
├── devops/
│   └── dev.kdl                      # zellij layout for make dev-all
├── e2e/                             # End-to-end tests (Playwright or Curl-based)
└── docs/                            # API endpoint documentation
```
