// Safe counterpart for go-tls-insecure-skip-verify: verification stays on.
package client

import (
	"crypto/tls"
	"crypto/x509"
)

func config(pool *x509.CertPool) *tls.Config {
	return &tls.Config{RootCAs: pool, InsecureSkipVerify: false}
}
