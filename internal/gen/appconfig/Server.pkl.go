// Code generated from Pkl module `starship.AppConfig`. DO NOT EDIT.
package appconfig

type Server struct {
	Host string `pkl:"host"`

	Port uint16 `pkl:"port"`

	// Dev only: proxy every non-API request to this origin (the Vite dev server,
	// http://localhost:31281). Null serves the web build embedded in the binary.
	DevProxy *string `pkl:"devProxy"`

	// Request read header timeout in seconds.
	ReadHeaderTimeoutSeconds uint16 `pkl:"readHeaderTimeoutSeconds"`

	// Graceful shutdown timeout in seconds.
	ShutdownTimeoutSeconds uint16 `pkl:"shutdownTimeoutSeconds"`
}
