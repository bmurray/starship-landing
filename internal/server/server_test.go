package server

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/bmurray/starship-landing/internal/gen/appconfig"
)

const indexHTML = `<!doctype html><html><body><div id="root"></div><script type="module" src="/assets/index-abc123.js"></script></body></html>`

func testFS() fstest.MapFS {
	return fstest.MapFS{
		"index.html":               {Data: []byte(indexHTML)},
		"assets/index-abc123.js":   {Data: []byte("console.log('hi')")},
		"assets/index-def456.css":  {Data: []byte("body{}")},
		"assets/booster-aa11.glb":  {Data: []byte("glTF\x02\x00\x00\x00")},
		"assets/engine-bb22.mp3":   {Data: []byte("ID3")},
		"assets/wind-cc33.ogg":     {Data: []byte("OggS")},
		"assets/physics-dd44.wasm": {Data: []byte("\x00asm\x01\x00\x00\x00")},
		"models/tower.glb":         {Data: []byte("glTF\x02\x00\x00\x00 tower")},
		"favicon.svg":              {Data: []byte("<svg/>")},
	}
}

func newTestHandler(t *testing.T) http.Handler {
	t.Helper()
	h, err := Handler(appconfig.Server{Port: 31280}, testFS(), "v1.2.3")
	if err != nil {
		t.Fatal(err)
	}
	return h
}

func do(t *testing.T, h http.Handler, method, target string, hdr map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(method, target, nil)
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func TestHealthz(t *testing.T) {
	h := newTestHandler(t)
	rec := do(t, h, http.MethodGet, "/api/healthz", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d", rec.Code)
	}
	if ct := rec.Header().Get("Content-Type"); ct != "application/json" {
		t.Errorf("Content-Type = %q", ct)
	}
	if cc := rec.Header().Get("Cache-Control"); cc != "no-store" {
		t.Errorf("Cache-Control = %q", cc)
	}
	var body struct {
		OK      bool   `json:"ok"`
		Version string `json:"version"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if !body.OK || body.Version != "v1.2.3" {
		t.Errorf("body = %+v", body)
	}

	if rec := do(t, h, http.MethodHead, "/api/healthz", nil); rec.Code != http.StatusOK {
		t.Errorf("HEAD status = %d", rec.Code)
	}
	if rec := do(t, h, http.MethodPost, "/api/healthz", nil); rec.Code != http.StatusMethodNotAllowed {
		t.Errorf("POST status = %d, want 405", rec.Code)
	}
}

func TestUnknownAPIIs404JSON(t *testing.T) {
	rec := do(t, newTestHandler(t), http.MethodGet, "/api/nope", nil)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("status = %d", rec.Code)
	}
	if ct := rec.Header().Get("Content-Type"); ct != "application/json" {
		t.Errorf("Content-Type = %q", ct)
	}
	if strings.Contains(rec.Body.String(), "<html") {
		t.Error("unknown API path served the SPA")
	}
}

func TestSPAFallback(t *testing.T) {
	h := newTestHandler(t)
	for _, p := range []string{"/", "/index.html", "/play", "/levels/3/replay", "/play/"} {
		rec := do(t, h, http.MethodGet, p, nil)
		if rec.Code != http.StatusOK {
			t.Errorf("%s: status = %d", p, rec.Code)
			continue
		}
		if rec.Body.String() != indexHTML {
			t.Errorf("%s: did not serve index.html", p)
		}
		if ct := rec.Header().Get("Content-Type"); ct != "text/html; charset=utf-8" {
			t.Errorf("%s: Content-Type = %q", p, ct)
		}
		if cc := rec.Header().Get("Cache-Control"); cc != cacheRevalidate {
			t.Errorf("%s: Cache-Control = %q", p, cc)
		}
	}
}

func TestMissingFilesAre404(t *testing.T) {
	h := newTestHandler(t)
	for _, p := range []string{"/assets/gone-123.js", "/missing.png", "/assets/nothing"} {
		rec := do(t, h, http.MethodGet, p, nil)
		if rec.Code != http.StatusNotFound {
			t.Errorf("%s: status = %d, want 404", p, rec.Code)
		}
		if strings.Contains(rec.Body.String(), "<html") {
			t.Errorf("%s: served index.html for a missing file", p)
		}
	}
}

func TestStaticMethods(t *testing.T) {
	h := newTestHandler(t)
	if rec := do(t, h, http.MethodHead, "/", nil); rec.Code != http.StatusOK {
		t.Errorf("HEAD / = %d", rec.Code)
	}
	if rec := do(t, h, http.MethodPost, "/", nil); rec.Code != http.StatusMethodNotAllowed {
		t.Errorf("POST / = %d, want 405", rec.Code)
	}
}

func TestCacheHeadersAndTypes(t *testing.T) {
	h := newTestHandler(t)
	cases := []struct {
		path, contentType, cache string
	}{
		{"/assets/index-abc123.js", "text/javascript; charset=utf-8", cacheImmutable},
		{"/assets/index-def456.css", "text/css; charset=utf-8", cacheImmutable},
		{"/assets/booster-aa11.glb", "model/gltf-binary", cacheImmutable},
		{"/assets/engine-bb22.mp3", "audio/mpeg", cacheImmutable},
		{"/assets/wind-cc33.ogg", "audio/ogg", cacheImmutable},
		{"/assets/physics-dd44.wasm", "application/wasm", cacheImmutable},
		{"/models/tower.glb", "model/gltf-binary", cacheRevalidate},
		{"/favicon.svg", "image/svg+xml", cacheRevalidate},
	}
	for _, tc := range cases {
		rec := do(t, h, http.MethodGet, tc.path, nil)
		if rec.Code != http.StatusOK {
			t.Errorf("%s: status = %d", tc.path, rec.Code)
			continue
		}
		if ct := rec.Header().Get("Content-Type"); ct != tc.contentType {
			t.Errorf("%s: Content-Type = %q, want %q", tc.path, ct, tc.contentType)
		}
		if cc := rec.Header().Get("Cache-Control"); cc != tc.cache {
			t.Errorf("%s: Cache-Control = %q, want %q", tc.path, cc, tc.cache)
		}
		if rec.Header().Get("ETag") == "" {
			t.Errorf("%s: no ETag", tc.path)
		}
		if rec.Header().Get("X-Content-Type-Options") != "nosniff" {
			t.Errorf("%s: no nosniff", tc.path)
		}
		want := string(testFS()[strings.TrimPrefix(tc.path, "/")].Data)
		if rec.Body.String() != want {
			t.Errorf("%s: wrong body", tc.path)
		}
	}
}

func TestETagRevalidation(t *testing.T) {
	h := newTestHandler(t)
	for _, p := range []string{"/", "/play", "/models/tower.glb", "/assets/index-abc123.js"} {
		first := do(t, h, http.MethodGet, p, nil)
		etag := first.Header().Get("ETag")
		if etag == "" {
			t.Fatalf("%s: no ETag", p)
		}
		second := do(t, h, http.MethodGet, p, map[string]string{"If-None-Match": etag})
		if second.Code != http.StatusNotModified {
			t.Errorf("%s: revalidation status = %d, want 304", p, second.Code)
		}
	}
	a := do(t, h, http.MethodGet, "/assets/index-abc123.js", nil).Header().Get("ETag")
	b := do(t, h, http.MethodGet, "/assets/index-def456.css", nil).Header().Get("ETag")
	if a == b {
		t.Error("different files share an ETag")
	}
}

func TestRangeRequest(t *testing.T) {
	rec := do(t, newTestHandler(t), http.MethodGet, "/assets/engine-bb22.mp3", map[string]string{"Range": "bytes=0-1"})
	if rec.Code != http.StatusPartialContent || rec.Body.String() != "ID" {
		t.Errorf("range: status %d body %q", rec.Code, rec.Body.String())
	}
}

func TestNoAssetsNoProxy(t *testing.T) {
	if _, err := Handler(appconfig.Server{Port: 31280}, nil, "dev"); err == nil {
		t.Error("want an error with neither embedded assets nor a dev proxy")
	}
	if _, err := Handler(appconfig.Server{Port: 31280}, fstest.MapFS{"a.js": {Data: []byte("x")}}, "dev"); err == nil {
		t.Error("want an error for a build without index.html")
	}
}

func TestDevProxy(t *testing.T) {
	vite := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, "vite:"+r.Method+" "+r.URL.Path)
	}))
	defer vite.Close()
	target := vite.URL
	h, err := Handler(appconfig.Server{Port: 31280, DevProxy: &target}, nil, "dev")
	if err != nil {
		t.Fatal(err)
	}
	if rec := do(t, h, http.MethodGet, "/src/main.tsx", nil); rec.Body.String() != "vite:GET /src/main.tsx" {
		t.Errorf("proxy body = %q", rec.Body.String())
	}
	// The API stays in Go, never proxied.
	if rec := do(t, h, http.MethodGet, "/api/healthz", nil); !strings.Contains(rec.Body.String(), `"ok":true`) {
		t.Errorf("healthz through dev proxy = %q", rec.Body.String())
	}
}

func TestDevProxyDown(t *testing.T) {
	target := "http://127.0.0.1:1"
	h, err := Handler(appconfig.Server{Port: 31280, DevProxy: &target}, nil, "dev")
	if err != nil {
		t.Fatal(err)
	}
	if rec := do(t, h, http.MethodGet, "/", nil); rec.Code != http.StatusBadGateway {
		t.Errorf("status = %d, want 502", rec.Code)
	}
}

func TestRecoverPanics(t *testing.T) {
	h := recoverPanics(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { panic("boom") }))
	if rec := do(t, h, http.MethodGet, "/", nil); rec.Code != http.StatusInternalServerError {
		t.Errorf("status = %d, want 500", rec.Code)
	}
}
