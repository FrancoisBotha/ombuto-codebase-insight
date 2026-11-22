// Fixture for go-insecure-random. Never executed.
package auth

import (
	"fmt"
	"math/rand"
)

func resetCode() string {
	return fmt.Sprintf("%06d", rand.Intn(1000000)) // expect-match
}

func newSession() int64 {
	sessionID := rand.Int63() // expect-match
	return sessionID
}
