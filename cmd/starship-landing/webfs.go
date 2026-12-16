//go:build !dev

package main

import (
	"io/fs"

	"github.com/bmurray/starship-landing/web"
)

// webFS is the web build embedded in the production binary.
func webFS() fs.FS { return web.FS() }
