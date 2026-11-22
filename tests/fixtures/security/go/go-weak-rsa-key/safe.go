// Safe counterpart for go-weak-rsa-key: 2048 bits and more.
package keys

import (
	"crypto/rand"
	"crypto/rsa"
)

func generate() (*rsa.PrivateKey, error) {
	return rsa.GenerateKey(rand.Reader, 3072)
}
