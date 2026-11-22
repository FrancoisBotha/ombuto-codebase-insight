// Fixture for go-weak-rsa-key. Never executed.
package keys

import (
	"crypto/rand"
	"crypto/rsa"
)

func generate() (*rsa.PrivateKey, error) {
	return rsa.GenerateKey(rand.Reader, 1024) // expect-match
}
