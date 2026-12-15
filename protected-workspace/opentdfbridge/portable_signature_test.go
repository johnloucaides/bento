//go:build linux

package opentdfbridge

// Actual ML-DSA-87 operations over synthetic records, using the host OpenSSL
// CLI. Test-only: not a provider adapter, qualified key custody, grant wire
// format, signed checkpoint, or production authorization path.
import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/sha512"
	"encoding/asn1"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

const (
	pqRevisionContext = "FW.FIXTURE.REVISION.V1"
	pqSnapshotContext = "FW.FIXTURE.SNAPSHOT.V1"
	pqEvidenceContext = "FW.FIXTURE.AUTH.V1"
	pqSignatureBytes  = 4627
)

// Enforce the exact FIPS 204 ML-DSA-87 SPKI OID, absent parameters, and
// public-key length. No accepting a different scheme merely because an
// external verifier returns success. Canonical DER only.
func pq87PublicKey(der []byte) bool {
	if len(der) != 2614 {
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
	if e != nil || len(rest) != 0 || !spki.Algorithm.OID.Equal(asn1.ObjectIdentifier{2, 16, 840, 1, 101, 3, 4, 3, 19}) || len(spki.Algorithm.Parameters.FullBytes) != 0 || spki.Key.BitLength != 2592*8 || len(spki.Key.Bytes) != 2592 {
		return false
	}
	canonical, e := asn1.Marshal(spki)
	return e == nil && bytes.Equal(canonical, der)
}

type pqFixtureProvider struct{ binary, dir string }

func newPQFixtureProvider(t *testing.T) pqFixtureProvider {
	t.Helper()
	bin, e := exec.LookPath("openssl")
	if e != nil {
		t.Fatal("required OpenSSL CLI unavailable", e)
	}
	bin, e = filepath.EvalSymlinks(bin)
	if e != nil {
		t.Fatal(e)
	}
	bin, e = filepath.Abs(bin)
	if e != nil {
		t.Fatal(e)
	}
	p := pqFixtureProvider{bin, t.TempDir()}
	b, e := os.ReadFile(bin)
	if e != nil {
		t.Fatal(e)
	}
	out, e := p.run("version", "-a")
	if e != nil {
		t.Fatal(e, string(out))
	}
	t.Logf("OpenSSL executable %s SHA-256=%x\n%s", bin, sha256.Sum256(b), out)
	return p
}
func (p pqFixtureProvider) run(args ...string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	return exec.CommandContext(ctx, p.binary, args...).CombinedOutput()
}
func (p pqFixtureProvider) key(t *testing.T, alg, name string) (string, []byte) {
	t.Helper()
	priv := filepath.Join(p.dir, name+".pem")
	pub := filepath.Join(p.dir, name+".der")
	out, e := p.run("genpkey", "-algorithm", alg, "-out", priv)
	if e != nil {
		t.Fatal(e, string(out))
	}
	if e = os.Chmod(priv, 0600); e != nil {
		t.Fatal(e)
	}
	out, e = p.run("pkey", "-in", priv, "-pubout", "-outform", "DER", "-out", pub)
	if e != nil {
		t.Fatal(e, string(out))
	}
	b, e := os.ReadFile(pub)
	if e != nil {
		t.Fatal(e)
	}
	return priv, b
}
func (p pqFixtureProvider) file(t *testing.T, b []byte) string {
	t.Helper()
	f, e := os.CreateTemp(p.dir, "record-")
	if e != nil {
		t.Fatal(e)
	}
	if _, e = f.Write(b); e != nil {
		f.Close()
		t.Fatal(e)
	}
	if e = f.Close(); e != nil {
		t.Fatal(e)
	}
	return f.Name()
}
func (p pqFixtureProvider) sign(t *testing.T, priv, domain string, body []byte) []byte {
	t.Helper()
	msg := p.file(t, body)
	sig := p.file(t, nil)
	out, e := p.run("pkeyutl", "-sign", "-inkey", priv, "-rawin", "-in", msg, "-out", sig, "-pkeyopt", "context-string:"+domain)
	if e != nil {
		t.Fatal(e, string(out))
	}
	b, e := os.ReadFile(sig)
	if e != nil {
		t.Fatal(e)
	}
	return b
}
func (p pqFixtureProvider) verify(t *testing.T, pub []byte, domain string, body, sig []byte) bool {
	t.Helper()
	if !pq87PublicKey(pub) || len(sig) != pqSignatureBytes || len(body) == 0 || len(body) > 16384 {
		return false
	}
	_, e := p.run("pkeyutl", "-verify", "-pubin", "-keyform", "DER", "-inkey", p.file(t, pub), "-rawin", "-in", p.file(t, body), "-sigfile", p.file(t, sig), "-pkeyopt", "context-string:"+domain)
	return e == nil
}
func pqRecord(t *testing.T, v any) []byte {
	t.Helper()
	b, e := json.Marshal(v)
	if e != nil {
		t.Fatal(e)
	}
	return b
}

type pqFixturePacket struct {
	packet                   faPacket
	revisionSig, evidenceSig []byte
}
type pqFixtureGraph struct {
	packets   []pqFixturePacket
	snapshots map[fixtureDigest][]byte
}
type pqFixtureTrust struct {
	history   faTrust
	authority []byte
	actors    map[string][]byte
}

// Key pins and historical anchors are supplied by the trusted fixture, not
// by the packets. Signature verification cannot replace faHistory's checks.
// The snapshot/evidence bodies are the existing synthetic JSON model, not
// Forge's admitted canonical authority wire format (not yet available here).
func (p pqFixtureProvider) graph(t *testing.T, trust pqFixtureTrust, g pqFixtureGraph) bool {
	t.Helper()
	if len(g.packets) == 0 || len(g.packets) > 128 || len(g.snapshots) != len(trust.history.Snapshots) || len(g.snapshots) > 128 {
		return false
	}
	for id, s := range trust.history.Snapshots {
		body := pqRecord(t, s)
		sig, ok := g.snapshots[id]
		if !ok || sha512.Sum384(body) != id || !p.verify(t, trust.authority, pqSnapshotContext, body, sig) {
			return false
		}
	}
	packets := make([]faPacket, 0, len(g.packets))
	for _, x := range g.packets {
		r, e := fixtureDecodeRevision(x.packet.Body)
		if e != nil {
			return false
		}
		pub, ok := trust.actors[r.actor]
		if !ok || !p.verify(t, pub, pqRevisionContext, x.packet.Body, x.revisionSig) || !p.verify(t, trust.authority, pqEvidenceContext, pqRecord(t, x.packet.Evidence), x.evidenceSig) {
			return false
		}
		packets = append(packets, x.packet)
	}
	return faHistory(context.Background(), trust.history, packets) == nil
}

func TestPublishedPortablePQSignature(t *testing.T) {
	p := newPQFixtureProvider(t)
	authority, apub := p.key(t, "ML-DSA-87", "authority")
	writer, wpub := p.key(t, "ML-DSA-87", "writer")
	reader, rpub := p.key(t, "ML-DSA-87", "reader")
	other, opub := p.key(t, "ML-DSA-87", "other")
	for _, pub := range [][]byte{apub, wpub, rpub, opub} {
		if !pq87PublicKey(pub) {
			t.Fatal("unexpected ML-DSA-87 SPKI")
		}
	}
	f := faSetup(t)
	trust := pqFixtureTrust{f.trust, apub, map[string][]byte{"oldwriter": wpub, "reader": rpub}}
	g := pqFixtureGraph{snapshots: map[fixtureDigest][]byte{}}
	for id, s := range f.trust.Snapshots {
		g.snapshots[id] = p.sign(t, authority, pqSnapshotContext, pqRecord(t, s))
	}
	for _, packet := range f.packets {
		r, e := fixtureDecodeRevision(packet.Body)
		if e != nil {
			t.Fatal(e)
		}
		key := writer
		if r.actor == "reader" {
			key = reader
		}
		g.packets = append(g.packets, pqFixturePacket{packet, p.sign(t, key, pqRevisionContext, packet.Body), p.sign(t, authority, pqEvidenceContext, pqRecord(t, packet.Evidence))})
	}
	if !p.graph(t, trust, g) {
		t.Fatal("signed graph refused")
	}
	t.Run("reordered signed graph", func(t *testing.T) {
		x := g
		x.packets = []pqFixturePacket{g.packets[3], g.packets[1], g.packets[0], g.packets[2]}
		if !p.graph(t, trust, x) {
			t.Fatal("valid reordered graph refused")
		}
	})
	base := g.packets[0]
	for _, tc := range []struct {
		name           string
		pub, body, sig []byte
		domain         string
	}{
		{"wrong signer", opub, base.packet.Body, base.revisionSig, pqRevisionContext},
		{"wrong context", wpub, base.packet.Body, base.revisionSig, pqEvidenceContext},
		{"wrong role", apub, base.packet.Body, base.revisionSig, pqRevisionContext},
		{"short signature", wpub, base.packet.Body, base.revisionSig[:len(base.revisionSig)-1], pqRevisionContext},
		{"tampered signature", wpub, base.packet.Body, func() []byte { b := bytes.Clone(base.revisionSig); b[0] ^= 1; return b }(), pqRevisionContext},
		{"tampered record", wpub, func() []byte { b := bytes.Clone(base.packet.Body); b[30] ^= 1; return b }(), base.revisionSig, pqRevisionContext},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if p.verify(t, tc.pub, tc.domain, tc.body, tc.sig) {
				t.Fatal("invalid signature accepted")
			}
		})
	}
	for _, alg := range []string{"ML-DSA-44", "ML-DSA-65", "ED25519"} {
		t.Run("reject "+alg, func(t *testing.T) {
			_, pub := p.key(t, alg, alg)
			if pq87PublicKey(pub) || p.verify(t, pub, pqRevisionContext, base.packet.Body, base.revisionSig) {
				t.Fatal("alternate algorithm accepted")
			}
		})
	}
	t.Run("wrong key encoded as 87", func(t *testing.T) {
		pub := bytes.Clone(wpub)
		pub[16] ^= 1
		if pq87PublicKey(pub) {
			t.Fatal("wrong OID accepted")
		}
	})
	t.Run("unsigned snapshot", func(t *testing.T) {
		x := g
		x.snapshots = map[fixtureDigest][]byte{f.old: g.snapshots[f.old]}
		if p.graph(t, trust, x) {
			t.Fatal("missing signature accepted")
		}
	})
	t.Run("snapshot signed by revision actor", func(t *testing.T) {
		x := g
		x.snapshots = map[fixtureDigest][]byte{f.old: p.sign(t, writer, pqSnapshotContext, pqRecord(t, f.trust.Snapshots[f.old])), f.current: g.snapshots[f.current]}
		if p.graph(t, trust, x) {
			t.Fatal("wrong role accepted")
		}
	})
	t.Run("valid signature without historical authorization", func(t *testing.T) {
		x := g
		x.packets = append([]pqFixturePacket(nil), g.packets...)
		a := &x.packets[0]
		a.packet.Evidence.Seq = 19
		a.evidenceSig = p.sign(t, authority, pqEvidenceContext, pqRecord(t, a.packet.Evidence))
		if !p.verify(t, apub, pqEvidenceContext, pqRecord(t, a.packet.Evidence), a.evidenceSig) {
			t.Fatal("fixture signature failed")
		}
		changed := trust
		changed.history.Anchors = map[fixtureDigest]faEvidence{}
		for id, e := range trust.history.Anchors {
			changed.history.Anchors[id] = e
		}
		changed.history.Anchors[a.packet.Evidence.Revision] = a.packet.Evidence
		if p.graph(t, changed, x) {
			t.Fatal("signature bypassed expired grant")
		}
	})
	t.Run("valid revision signatures do not override ciphertext", func(t *testing.T) {
		x := g
		x.packets = append([]pqFixturePacket(nil), g.packets...)
		x.packets[0].packet.Ciphertext = bytes.Clone(x.packets[0].packet.Ciphertext)
		x.packets[0].packet.Ciphertext[0] ^= 1
		if p.graph(t, trust, x) {
			t.Fatal("tampered ciphertext accepted")
		}
	})
	t.Run("historical signature does not renew grant", func(t *testing.T) {
		if !p.graph(t, trust, g) || faLive(trust.history, f.old, 12, f.writer, "oldwriter", true, faEdit) || !faLive(trust.history, f.current, 23, f.reader, "reader", true, faRead) {
			t.Fatal("live and historical authority confused")
		}
	})
	_ = other // generated unrelated signer is never trusted
}
