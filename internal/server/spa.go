package server

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"path"
	"strings"
	"time"
)

// Cache-Control values for the built app.
const (
	// Vite writes content-hashed file names under assets/: cache them for good.
	cacheImmutable = "public, max-age=31536000, immutable"
	// index.html and unhashed public/ files: always revalidate (cheap, via ETag).
	cacheRevalidate = "no-cache"
)

// contentTypes pins the MIME type of game assets. Go's built-in table lacks
// most of these and distroless has no /etc/mime.types, so do not rely on the OS.
var contentTypes = map[string]string{
	".html":        "text/html; charset=utf-8",
	".js":          "text/javascript; charset=utf-8",
	".mjs":         "text/javascript; charset=utf-8",
	".css":         "text/css; charset=utf-8",
	".json":        "application/json",
	".map":         "application/json",
	".webmanifest": "application/manifest+json",
	".svg":         "image/svg+xml",
	".png":         "image/png",
	".jpg":         "image/jpeg",
	".jpeg":        "image/jpeg",
	".webp":        "image/webp",
	".avif":        "image/avif",
	".ico":         "image/x-icon",
	".ktx2":        "image/ktx2",
	".hdr":         "image/vnd.radiance",
	".exr":         "image/x-exr",
	".glb":         "model/gltf-binary",
	".gltf":        "model/gltf+json",
	".bin":         "application/octet-stream",
	".wasm":        "application/wasm",
	".mp3":         "audio/mpeg",
	".ogg":         "audio/ogg",
	".oga":         "audio/ogg",
	".opus":        "audio/ogg",
	".wav":         "audio/wav",
	".m4a":         "audio/mp4",
	".mp4":         "video/mp4",
	".webm":        "video/webm",
	".woff":        "font/woff",
	".woff2":       "font/woff2",
	".ttf":         "font/ttf",
	".txt":         "text/plain; charset=utf-8",
}

// spa serves the built web app: real files with cache headers, an ETag per
// file (embedded files carry no modification time, so this is what makes
// revalidation a 304), and index.html for every extensionless unknown path so
// client-side routes load.
type spa struct {
	fs    fs.FS
	etags map[string]string
}

func newSPA(staticFS fs.FS) (*spa, error) {
	if _, err := fs.Stat(staticFS, "index.html"); err != nil {
		return nil, fmt.Errorf("web build has no index.html (run `make web-build`): %w", err)
	}
	etags := map[string]string{}
	err := fs.WalkDir(staticFS, ".", func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		f, err := staticFS.Open(p)
		if err != nil {
			return err
		}
		defer f.Close()
		h := sha256.New()
		if _, err := io.Copy(h, f); err != nil {
			return err
		}
		etags[p] = `"` + hex.EncodeToString(h.Sum(nil)[:12]) + `"`
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("hash web build: %w", err)
	}
	return &spa{fs: staticFS, etags: etags}, nil
}

func (s *spa) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	p := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
	if p == "" || p == "index.html" {
		s.serveIndex(w, r)
		return
	}
	if etag, ok := s.etags[p]; ok {
		if strings.HasPrefix(p, "assets/") {
			w.Header().Set("Cache-Control", cacheImmutable)
		} else {
			w.Header().Set("Cache-Control", cacheRevalidate)
		}
		s.serveFile(w, r, p, etag)
		return
	}
	// A missing file (anything with an extension, or under assets/) is a 404,
	// not the app: a broken asset URL must not come back as HTML.
	if path.Ext(p) != "" || strings.HasPrefix(p, "assets/") {
		w.Header().Set("Cache-Control", cacheRevalidate)
		http.NotFound(w, r)
		return
	}
	s.serveIndex(w, r)
}

func (s *spa) serveIndex(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", cacheRevalidate)
	s.serveFile(w, r, "index.html", s.etags["index.html"])
}

func (s *spa) serveFile(w http.ResponseWriter, r *http.Request, p, etag string) {
	if ct, ok := contentTypes[strings.ToLower(path.Ext(p))]; ok {
		w.Header().Set("Content-Type", ct)
	}
	w.Header().Set("ETag", etag)
	f, err := s.fs.Open(p)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()
	rs, ok := f.(io.ReadSeeker)
	if !ok {
		// embed.FS, os.DirFS and fstest.MapFS files all seek.
		http.Error(w, "unseekable file", http.StatusInternalServerError)
		return
	}
	// ServeContent honours the ETag for If-None-Match / If-Range and handles Range and HEAD.
	// The name only matters for Content-Type sniffing, which the header above pre-empts.
	// Embedded files have no modification time; the zero time omits Last-Modified.
	http.ServeContent(w, r, path.Base(p), time.Time{}, rs)
}
