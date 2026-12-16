// Package config embeds the Starship Landing Pkl schema package so runtime
// config files can amend "@schema/AppConfig.pkl" without any on-disk project.
package config

import "embed"

// SchemaFS is the embedded Pkl schema package (modules + project files).
//
//go:embed *.pkl PklProject PklProject.deps.json
var SchemaFS embed.FS
