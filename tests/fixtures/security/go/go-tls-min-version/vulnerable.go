// Fixture for go-tls-min-version. Never executed.
package server

import "crypto/tls"

var legacy = &tls.Config{
	MinVersion: tls.VersionTLS10, // expect-match
}

func allowOld(cfg *tls.Config) {
	cfg.MinVersion = tls.VersionSSL30 // expect-match
}
