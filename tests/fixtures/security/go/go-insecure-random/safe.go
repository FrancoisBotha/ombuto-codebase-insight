// Safe counterpart for go-insecure-random: math/rand for jitter, crypto/rand for tokens.
package auth

import (
	crand "crypto/rand"
	"math/rand"
	"time"
)

func backoff() time.Duration {
	delay := time.Duration(rand.Intn(500)) * time.Millisecond
	return delay
}

func newToken() []byte {
	token := make([]byte, 32)
	crand.Read(token)
	return token
}
