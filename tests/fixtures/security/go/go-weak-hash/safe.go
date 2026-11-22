// Safe counterpart for go-weak-hash: SHA-256.
package auth

import "crypto/sha256"

func digest(data []byte) []byte {
	sum := sha256.Sum256(data)
	h := sha256.New()
	h.Write(sum[:])
	return h.Sum(nil)
}
