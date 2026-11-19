package auth

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"strings"
	"time"

	"golang.org/x/crypto/bcrypt"
)

var ErrBadSignature = errors.New("signature mismatch")

type Keyring struct {
	Current  []byte
	Previous [][]byte
	Rotated  time.Time
}

func (k *Keyring) RotateSigningKey(fresh []byte, keep int) {
	k.Previous = append([][]byte{k.Current}, k.Previous...)
	if len(k.Previous) > keep {
		k.Previous = k.Previous[:keep]
	}
	k.Current = fresh
	k.Rotated = time.Now()
}

func VerifySignature(k *Keyring, payload, sig string) error {
	for _, key := range append([][]byte{k.Current}, k.Previous...) {
		mac := hmac.New(sha256.New, key)
		mac.Write([]byte(payload))
		want := base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
		if hmac.Equal([]byte(want), []byte(sig)) {
			return nil
		}
	}
	return ErrBadSignature
}

func HashPassword(plain string) (string, error) {
	out, err := bcrypt.GenerateFromPassword([]byte(strings.TrimSpace(plain)), 12)
	if err != nil {
		return "", err
	}
	return string(out), nil
}
