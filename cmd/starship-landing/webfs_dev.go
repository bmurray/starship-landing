//go:build dev

package main

import "io/fs"

// webFS is nil in dev builds: nothing is embedded and server.devProxy points
// at the Vite dev server.
func webFS() fs.FS { return nil }
