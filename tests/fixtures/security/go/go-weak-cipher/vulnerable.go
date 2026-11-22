// Fixture for go-weak-cipher. Never executed.
package crypt

import (
	"crypto/des"
	"crypto/rc4"
)

func ciphers(key []byte) {
	des.NewTripleDESCipher(key) // expect-match
	rc4.NewCipher(key) // expect-match
}
