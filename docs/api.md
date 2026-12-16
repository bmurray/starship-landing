# HTTP API

The Go server (`cmd/starship-landing`, `internal/server`) listens on `server.port`
(31280). It has one API endpoint; everything else is the static web game.

## `GET /api/healthz`

Liveness, readiness and startup probe. No input.

- `200 OK`, `Content-Type: application/json`, `Cache-Control: no-store`
  ```json
  {"ok": true, "version": "v0.1.0"}
  ```
  `version` is the release tag the binary was built with (`dev` for local builds).
- `HEAD` is answered like `GET` without a body.
- Any other method: `405` with `Allow: GET, HEAD` and `{"error":"method not allowed"}`.

## Unknown `/api/*` paths

`404`, `Content-Type: application/json`, body `{"error":"not found"}`. Never the SPA.

## Static files and the SPA

Production binaries embed the Vite build (`web/dist`, see `web/embed.go`). Only
`GET` and `HEAD` are allowed (`405` otherwise). Responses support `Range` and
carry an `ETag` (a content hash), so `If-None-Match` revalidation returns `304`.

| Request | Response | `Cache-Control` |
|---------|----------|-----------------|
| `/`, `/index.html` | `index.html` | `no-cache` |
| `/assets/<file>` that exists (Vite's content-hashed output) | the file | `public, max-age=31536000, immutable` |
| any other existing file (e.g. from `web/public/`) | the file | `no-cache` |
| a missing path with a file extension, or anything missing under `/assets/` | `404` | `no-cache` |
| any other missing path (client-side route, e.g. `/play`) | `index.html` (SPA fallback) | `no-cache` |

`Content-Type` is set from a fixed table, independent of the OS MIME database:
html, js/mjs, css, json, map, webmanifest, svg, png, jpg, webp, avif, ico,
`.ktx2` `image/ktx2`, `.hdr`, `.exr`, `.glb` `model/gltf-binary`, `.gltf`
`model/gltf+json`, `.bin`, `.wasm` `application/wasm`, `.mp3` `audio/mpeg`,
`.ogg`/`.oga`/`.opus` `audio/ogg`, `.wav`, `.m4a`, `.mp4`, `.webm`, woff/woff2/ttf.
Every response also sets `X-Content-Type-Options: nosniff` and
`Referrer-Policy: strict-origin-when-cross-origin`.

## Development

With `server.devProxy` set (`configs/dev.pkl`: `http://localhost:31281`), every
non-API request, including Vite's HMR websocket, is proxied to the Vite dev
server; `502` when it is not running. `/api/*` is still served by Go.

Tests: `internal/server/server_test.go` (Go) and `e2e/smoke.sh` (curl, `make e2e`).
