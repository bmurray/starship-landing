//go:build !dev

// Package web embeds the production web build (web/dist, from `bun run build`).
// Dev builds (-tags dev) leave this package out and proxy to Vite instead.
package web

import (
	"embed"
	"io/fs"
)

//go:embed all:dist
var dist embed.FS

// FS returns the built app rooted at dist/.
func FS() fs.FS {
	sub, err := fs.Sub(dist, "dist")
	if err != nil {
		panic(err)
	}
	return sub
}
