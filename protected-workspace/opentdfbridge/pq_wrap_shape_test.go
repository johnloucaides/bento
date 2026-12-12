package opentdfbridge

import (
	"encoding/asn1"
	"encoding/base64"
	"strings"
	"testing"
)

const probeKAS = "https://synthetic.invalid/kas"
const probeKID = "synthetic-kem1024"

func fixtureWrap(t *testing.T, ct, dek int) pqWrapShape {
	t.Helper()
	raw, e := asn1.Marshal(pqDEREnvelope{make([]byte, ct), make([]byte, dek)})
	if e != nil {
		t.Fatal(e)
	}
	return pqWrapShape{Type: "mlkem-wrapped", URL: probeKAS, Protocol: "kas", KID: probeKID, WrappedKey: base64.StdEncoding.EncodeToString(raw)}
}
func TestPQWrapShape(t *testing.T) {
	good := fixtureWrap(t, 1568, 60)
	if e := checkPQWrapShape([]pqWrapShape{good}, probeKAS, probeKID); e != nil {
		t.Fatal(e)
	}
	for _, tc := range []struct {
		name   string
		change func(*pqWrapShape)
	}{
		{"rsa", func(e *pqWrapShape) { e.Type = "wrapped" }},
		{"ec", func(e *pqWrapShape) { e.Type = "ec-wrapped" }},
		{"hybrid", func(e *pqWrapShape) { e.Type = "hybrid-wrapped" }},
		{"unknown", func(e *pqWrapShape) { e.Type = "unknown" }},
		{"wrong-kas", func(e *pqWrapShape) { e.URL = "https://other.invalid/kas" }},
		{"wrong-kid", func(e *pqWrapShape) { e.KID = "other" }},
		{"empty-kid", func(e *pqWrapShape) { e.KID = "" }},
		{"wrong-protocol", func(e *pqWrapShape) { e.Protocol = "other" }},
		{"ec-key", func(e *pqWrapShape) { e.EphemeralPublicKey = "unexpected" }},
		{"mlkem768-shape", func(e *pqWrapShape) { *e = fixtureWrap(t, 1088, 60) }},
		{"wrong-dek-length", func(e *pqWrapShape) { *e = fixtureWrap(t, 1568, 59) }},
		{"bad-base64", func(e *pqWrapShape) { e.WrappedKey = "!" }},
		{"base64-newline", func(e *pqWrapShape) { e.WrappedKey += "\n" }},
		{"oversize", func(e *pqWrapShape) { e.WrappedKey = strings.Repeat("A", 4097) }},
		{"trailing-der", func(e *pqWrapShape) {
			r, _ := base64.StdEncoding.DecodeString(e.WrappedKey)
			e.WrappedKey = base64.StdEncoding.EncodeToString(append(r, 0))
		}},
		{"extra-sequence-field", func(e *pqWrapShape) {
			r, err := asn1.Marshal(struct {
				KEMCiphertext []byte `asn1:"tag:0"`
				EncryptedDEK  []byte `asn1:"tag:1"`
				Extra         int
			}{make([]byte, 1568), make([]byte, 60), 1})
			if err != nil {
				t.Fatal(err)
			}
			e.WrappedKey = base64.StdEncoding.EncodeToString(r)
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			v := good
			tc.change(&v)
			if checkPQWrapShape([]pqWrapShape{v}, probeKAS, probeKID) == nil {
				t.Fatal("unexpected acceptance")
			}
		})
	}
	for _, entries := range [][]pqWrapShape{nil, {good, good}, {good, {Type: "wrapped"}}} {
		if checkPQWrapShape(entries, probeKAS, probeKID) == nil {
			t.Fatal("alternate or absent wrap accepted")
		}
	}
	if checkPQWrapShape([]pqWrapShape{good}, probeKAS, "") == nil {
		t.Fatal("missing trusted recipient accepted")
	}
}
