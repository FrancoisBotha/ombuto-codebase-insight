// Fixture for go-tls-insecure-skip-verify. Never executed.
package client

import (
	"crypto/tls"
	"net/http"
)

var insecure = &http.Client{Transport: &http.Transport{
	TLSClientConfig: &tls.Config{InsecureSkipVerify: true}, // expect-match
}}

func relax(cfg *tls.Config) {
	cfg.InsecureSkipVerify = true // expect-match
}
