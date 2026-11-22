// Safe counterpart for go-weak-cipher: AES-GCM.
package crypt

import (
	"crypto/aes"
	"crypto/cipher"
)

func ciphers(key []byte) (cipher.AEAD, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}
