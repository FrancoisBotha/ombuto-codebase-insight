// Safe counterpart for go-tls-min-version: TLS 1.2 or later.
package server

import "crypto/tls"

var modern = &tls.Config{
	MinVersion: tls.VersionTLS12,
}

func strict(cfg *tls.Config) {
	cfg.MinVersion = tls.VersionTLS13
}
