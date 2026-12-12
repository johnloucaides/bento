package opentdfbridge

import (
	"bytes"
	"encoding/asn1"
	"encoding/base64"
	"errors"
)

// Candidate preflight for the pinned OpenTDF pure-ML-KEM single-DEK
// profile. This is structural rejection only, never proof of recipient
// identity, authenticated policy, correct encapsulation, or PQ admission.
// No caller may use successful inspection to release plaintext.
type pqWrapShape struct {
	Type, URL, Protocol, KID, WrappedKey, EphemeralPublicKey string
}

var errPQWrapShape = errors.New("unsupported or malformed candidate PQ wrap")

type pqDEREnvelope struct {
	KEMCiphertext []byte `asn1:"tag:0"`
	EncryptedDEK  []byte `asn1:"tag:1"`
}

func checkPQWrapShape(entries []pqWrapShape, kas, kid string) error {
	// KAS and KID must already have been resolved and authenticated by the
	// trusted provider. A KID string alone is not a cryptographic identity.
	if kas == "" || kid == "" || len(entries) != 1 {
		return errPQWrapShape
	}
	e := entries[0]
	if e.Type != "mlkem-wrapped" || e.URL != kas || e.Protocol != "kas" || e.KID != kid || e.EphemeralPublicKey != "" || len(e.WrappedKey) > 4096 {
		return errPQWrapShape
	}
	raw, err := base64.StdEncoding.Strict().DecodeString(e.WrappedKey)
	if err != nil || base64.StdEncoding.EncodeToString(raw) != e.WrappedKey {
		return errPQWrapShape
	}
	var env pqDEREnvelope
	rest, err := asn1.Unmarshal(raw, &env)
	// FIPS 203 ML-KEM-1024 ciphertext: 1568 bytes. Pinned ocrypto uses
	// 12-byte GCM nonce + 32-byte DEK + 16-byte tag. No legacy shapes.
	if err != nil || len(rest) != 0 || len(env.KEMCiphertext) != 1568 || len(env.EncryptedDEK) != 60 {
		return errPQWrapShape
	}
	// encoding/asn1 can ignore excess fields inside a sequence. Require exact
	// canonical re-encoding, not just successful Unmarshal.
	canonical, err := asn1.Marshal(env)
	if err != nil || !bytes.Equal(raw, canonical) {
		return errPQWrapShape
	}
	return nil
}
