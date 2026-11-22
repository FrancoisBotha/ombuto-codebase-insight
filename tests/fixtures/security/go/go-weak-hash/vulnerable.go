// Fixture for go-weak-hash. Never executed.
package auth

import (
	"crypto/md5"
	"crypto/sha1"
)

func digest(password []byte) []byte {
	sum := md5.Sum(password) // expect-match
	h := sha1.New() // expect-match
	h.Write(sum[:])
	return h.Sum(nil)
}
