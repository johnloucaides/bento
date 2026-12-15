//go:build linux

package opentdfbridge

// Synthetic independent-object protection probe only. Not OpenTDF, an
// admitted wire protocol, provider adapter, key store or production loader.
import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha512"
	"encoding/asn1"
	"os"
	"testing"
)

const objectManifestContext = "FW.FIXTURE.OBJECTSET.V1"

type objectContext struct {
	Workspace, Object, Revision, Recipient string
	Policy, Label, RecipientKey            fixtureDigest
}
type objectEnvelope struct {
	Scope                                              objectContext
	Capsule, Salt, WrapNonce, Wrapped, DataNonce, Data []byte
}
type objectEntry struct {
	Scope  objectContext
	Digest fixtureDigest
}
type objectManifest struct {
	Domain  string
	Entries []objectEntry
}

func kem1024PublicKey(der []byte) bool {
	if len(der) != 1590 {
		return false
	}
	var spki struct {
		Algorithm struct {
			OID        asn1.ObjectIdentifier
			Parameters asn1.RawValue `asn1:"optional"`
		}
		Key asn1.BitString
	}
	rest, e := asn1.Unmarshal(der, &spki)
	if e != nil || len(rest) != 0 || !spki.Algorithm.OID.Equal(asn1.ObjectIdentifier{2, 16, 840, 1, 101, 3, 4, 4, 3}) || len(spki.Algorithm.Parameters.FullBytes) != 0 || spki.Key.BitLength != 1568*8 || len(spki.Key.Bytes) != 1568 {
		return false
	}
	canonical, e := asn1.Marshal(spki)
	return e == nil && bytes.Equal(canonical, der)
}
func objectRandom(t *testing.T, n int) []byte {
	t.Helper()
	b := make([]byte, n)
	if _, e := rand.Read(b); e != nil {
		t.Fatal(e)
	}
	return b
}

// RFC 5869 extract and one-block expand for 32 bytes, SHA-384. Fixture
// context binds recipient, scope, capsule and exact protected data digest.
func objectKEK(secret, salt, info []byte) []byte {
	extract := hmac.New(sha512.New384, salt)
	extract.Write(secret)
	prk := extract.Sum(nil)
	defer clear(prk)
	expand := hmac.New(sha512.New384, prk)
	expand.Write(info)
	expand.Write([]byte{1})
	out := expand.Sum(nil)
	defer clear(out)
	return bytes.Clone(out[:32])
}
func objectAEAD(key []byte) cipher.AEAD {
	b, e := aes.NewCipher(key)
	if e != nil {
		panic(e)
	}
	g, e := cipher.NewGCM(b)
	if e != nil {
		panic(e)
	}
	return g
}
func objectAAD(t *testing.T, domain string, s objectContext) []byte {
	return pqRecord(t, struct {
		Domain string
		Scope  objectContext
	}{domain, s})
}
func objectWrapAAD(t *testing.T, e objectEnvelope) []byte {
	return pqRecord(t, struct {
		Domain        string
		Scope         objectContext
		Capsule, Data fixtureDigest
	}{"FW.FIXTURE.WRAP.V1", e.Scope, sha512.Sum384(e.Capsule), sha512.Sum384(append(bytes.Clone(e.DataNonce), e.Data...))})
}
func objectSeal(t *testing.T, p pqFixtureProvider, scope objectContext, pub, plain []byte) objectEnvelope {
	t.Helper()
	if !kem1024PublicKey(pub) || sha512.Sum384(pub) != scope.RecipientKey {
		t.Fatal("wrong recipient key")
	}
	capFile, secretFile := p.file(t, nil), p.file(t, nil)
	defer os.Remove(secretFile)
	out, err := p.run("pkeyutl", "-encap", "-pubin", "-keyform", "DER", "-inkey", p.file(t, pub), "-out", capFile, "-secret", secretFile)
	if err != nil {
		t.Fatal(err, string(out))
	}
	capsule, err := os.ReadFile(capFile)
	if err != nil || len(capsule) != 1568 {
		t.Fatal("capsule", err)
	}
	secret, err := os.ReadFile(secretFile)
	if err != nil || len(secret) != 32 {
		t.Fatal("secret", err)
	}
	defer clear(secret)
	dek := objectRandom(t, 32)
	defer clear(dek)
	e := objectEnvelope{Scope: scope, Capsule: capsule, Salt: objectRandom(t, 32), WrapNonce: objectRandom(t, 12), DataNonce: objectRandom(t, 12)}
	e.Data = objectAEAD(dek).Seal(nil, e.DataNonce, plain, objectAAD(t, "FW.FIXTURE.DATA.V1", scope))
	aad := objectWrapAAD(t, e)
	kek := objectKEK(secret, e.Salt, aad)
	defer clear(kek)
	e.Wrapped = objectAEAD(kek).Seal(nil, e.WrapNonce, dek, aad)
	return e
}
func objectShape(e objectEnvelope) bool {
	return len(e.Capsule) == 1568 && len(e.Salt) == 32 && len(e.WrapNonce) == 12 && len(e.Wrapped) == 48 && len(e.DataNonce) == 12 && len(e.Data) >= 16 && len(e.Data) <= 65536
}

// Low-level cryptographic probe. The caller must separately check manifest,
// scope and current entitlement before decapsulation. ML-KEM implicit
// rejection may return a secret on altered capsules; AEAD must reject it.
func objectDecrypt(t *testing.T, p pqFixtureProvider, e objectEnvelope, priv string) ([]byte, error) {
	t.Helper()
	if !objectShape(e) {
		return nil, errRevision
	}
	secretFile := p.file(t, nil)
	defer os.Remove(secretFile)
	_, err := p.run("pkeyutl", "-decap", "-inkey", priv, "-in", p.file(t, e.Capsule), "-secret", secretFile)
	if err != nil {
		return nil, errRevision
	}
	secret, err := os.ReadFile(secretFile)
	if err != nil || len(secret) != 32 {
		return nil, errRevision
	}
	defer clear(secret)
	aad := objectWrapAAD(t, e)
	kek := objectKEK(secret, e.Salt, aad)
	defer clear(kek)
	dek, err := objectAEAD(kek).Open(nil, e.WrapNonce, e.Wrapped, aad)
	if err != nil {
		return nil, errRevision
	}
	defer clear(dek)
	return objectAEAD(dek).Open(nil, e.DataNonce, e.Data, objectAAD(t, "FW.FIXTURE.DATA.V1", e.Scope))
}

// External fixture supplies exact manifest pin, signer, expected object scope
// and live authorization; bundle has no ability to grant access. Recheck live
// authorization after opening, before returning plaintext. No key export.
func objectRead(t *testing.T, p pqFixtureProvider, manifest objectManifest, sig, pub []byte, pin fixtureDigest, e objectEnvelope, expected objectContext, priv string, allow func() bool, opens *int) ([]byte, error) {
	if allow == nil || !allow() || e.Scope != expected || !objectShape(e) || len(manifest.Entries) != 2 || manifest.Domain != objectManifestContext {
		return nil, errPermission
	}
	body := pqRecord(t, manifest)
	if sha512.Sum384(body) != pin || !p.verify(t, pub, objectManifestContext, body, sig) {
		return nil, errRevision
	}
	matches := 0
	seen := map[string]bool{}
	for _, r := range manifest.Entries {
		if r.Scope.Workspace != expected.Workspace || seen[r.Scope.Object] {
			return nil, errRevision
		}
		seen[r.Scope.Object] = true
		if r.Scope == expected && r.Digest == faHash(e) {
			matches++
		}
	}
	if matches != 1 || !allow() {
		return nil, errPermission
	}
	*opens++
	plain, err := objectDecrypt(t, p, e, priv)
	if err != nil {
		return nil, err
	}
	if !allow() {
		clear(plain)
		return nil, errPermission
	}
	return plain, nil
}
func TestPublishedPortableIndependentObjects(t *testing.T) {
	p := newPQFixtureProvider(t)
	alice, apub := p.key(t, "ML-KEM-1024", "alice-kem")
	bob, bpub := p.key(t, "ML-KEM-1024", "bob-kem")
	signer, spub := p.key(t, "ML-DSA-87", "object-manifest")
	if !kem1024PublicKey(apub) || !kem1024PublicKey(bpub) || kem1024PublicKey(spub) {
		t.Fatal("KEM profile")
	}
	a := objectContext{"w", "doc", "r1", "alice", fixtureRepeat(1), fixtureRepeat(2), sha512.Sum384(apub)}
	b := objectContext{"w", "slides", "r1", "bob", fixtureRepeat(3), fixtureRepeat(4), sha512.Sum384(bpub)}
	plainA, plainB := []byte("synthetic document"), []byte("synthetic presentation")
	ea, eb := objectSeal(t, p, a, apub, plainA), objectSeal(t, p, b, bpub, plainB)
	m := objectManifest{objectManifestContext, []objectEntry{{a, faHash(ea)}, {b, faHash(eb)}}}
	body := pqRecord(t, m)
	pin := sha512.Sum384(body)
	sig := p.sign(t, signer, objectManifestContext, body)
	opens := 0
	yes := func() bool { return true }
	no := func() bool { return false }
	read := func(e objectEnvelope, s objectContext, priv string, allow func() bool) ([]byte, error) {
		return objectRead(t, p, m, sig, spub, pin, e, s, priv, allow, &opens)
	}
	for _, r := range []struct {
		e     objectEnvelope
		s     objectContext
		priv  string
		plain []byte
	}{{ea, a, alice, plainA}, {eb, b, bob, plainB}} {
		got, err := read(r.e, r.s, r.priv, yes)
		if err != nil || !bytes.Equal(got, r.plain) {
			t.Fatal("authorized object", err)
		}
	}
	t.Run("denied before decapsulation", func(t *testing.T) {
		before := opens
		if got, err := read(eb, b, alice, no); err == nil || got != nil || opens != before {
			t.Fatal("unauthorized access")
		}
	})
	t.Run("wrong private key even if authorized", func(t *testing.T) {
		if got, err := read(eb, b, alice, yes); err == nil || got != nil {
			t.Fatal("cross recipient decrypt")
		}
	})
	t.Run("wrong object selection", func(t *testing.T) {
		before := opens
		if got, err := read(eb, a, alice, yes); err == nil || got != nil || opens != before {
			t.Fatal("object substitution")
		}
	})
	for _, tc := range []struct {
		name   string
		change func(*objectEnvelope)
	}{
		{"capsule", func(e *objectEnvelope) { e.Capsule = bytes.Clone(e.Capsule); e.Capsule[0] ^= 1 }},
		{"salt", func(e *objectEnvelope) { e.Salt = bytes.Clone(e.Salt); e.Salt[0] ^= 1 }},
		{"wrapped key", func(e *objectEnvelope) { e.Wrapped = bytes.Clone(e.Wrapped); e.Wrapped[0] ^= 1 }},
		{"wrap nonce", func(e *objectEnvelope) { e.WrapNonce = bytes.Clone(e.WrapNonce); e.WrapNonce[0] ^= 1 }},
		{"data nonce", func(e *objectEnvelope) { e.DataNonce = bytes.Clone(e.DataNonce); e.DataNonce[0] ^= 1 }},
		{"ciphertext", func(e *objectEnvelope) { e.Data = bytes.Clone(e.Data); e.Data[0] ^= 1 }},
		{"object", func(e *objectEnvelope) { e.Scope.Object = "other" }},
		{"revision", func(e *objectEnvelope) { e.Scope.Revision = "r2" }},
		{"workspace", func(e *objectEnvelope) { e.Scope.Workspace = "other" }},
		{"policy", func(e *objectEnvelope) { e.Scope.Policy[0] ^= 1 }},
		{"label", func(e *objectEnvelope) { e.Scope.Label[0] ^= 1 }},
		{"recipient", func(e *objectEnvelope) { e.Scope.Recipient = "bob" }},
		{"recipient key", func(e *objectEnvelope) { e.Scope.RecipientKey = sha512.Sum384(bpub) }},
	} {
		t.Run("tampered "+tc.name, func(t *testing.T) {
			x := ea
			tc.change(&x)
			before := opens
			if got, err := read(x, a, alice, yes); err == nil || got != nil || opens != before {
				t.Fatal("manifest bypass")
			}
			if got, err := objectDecrypt(t, p, x, alice); err == nil || got != nil {
				t.Fatal("AEAD context bypass")
			}
		})
	}
	t.Run("revoked before plaintext release", func(t *testing.T) {
		n := 0
		got, err := read(ea, a, alice, func() bool { n++; return n < 3 })
		if err == nil || got != nil || n != 3 {
			t.Fatal("revocation ignored", n)
		}
	})
	t.Run("wrong manifest pin", func(t *testing.T) {
		before := opens
		bad := pin
		bad[0] ^= 1
		got, err := objectRead(t, p, m, sig, spub, bad, ea, a, alice, yes, &opens)
		if err == nil || got != nil || opens != before {
			t.Fatal("wrong pin")
		}
	})
	t.Run("same content independently protected", func(t *testing.T) {
		again := objectSeal(t, p, a, apub, plainA)
		if bytes.Equal(ea.Data, again.Data) || bytes.Equal(ea.Capsule, again.Capsule) || faHash(ea) == faHash(again) {
			t.Fatal("unexpected reuse")
		}
	})
	t.Run("reject alternate KEM", func(t *testing.T) {
		_, pub := p.key(t, "ML-KEM-768", "lower-kem")
		if kem1024PublicKey(pub) {
			t.Fatal("alternate KEM accepted")
		}
	})
}
