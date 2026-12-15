//go:build linux

package opentdfbridge

// Synthetic manifest binding probe, not the Forge portable wire format.
// No file import, key transport, decryption or publication is implemented.
import (
	"bytes"
	"crypto/sha512"
	"sort"
	"testing"
)

const pmContext = "FW.FIXTURE.MANIFEST.V1"

type pmSelection struct {
	Deployment, Branch, Scope string
	Generation                uint32
	Previous                  fixtureDigest
}
type pmRevision struct {
	ID, Ciphertext, Evidence, RevisionSig, EvidenceSig fixtureDigest
	Size                                               int
}
type pmSnapshot struct {
	ID, Signature fixtureDigest
}
type pmBody struct {
	Domain                 string
	Version                int
	Selection              pmSelection
	Object                 faScope
	Genesis, Head, Current fixtureDigest
	Revisions              []pmRevision
	Snapshots              []pmSnapshot
}
type pmEnvelope struct {
	body, signature []byte
}
type pmTrust struct {
	graph     pqFixtureTrust
	selection pmSelection
	key       []byte
	anchor    fixtureDigest
}

// Only the independently selected cut and exact packet bytes contribute to
// the candidate body. Sort digests, not semantic parent arrays. No digest
// supplied by a transport is accepted instead of hashing the actual bytes.
func pmBuild(t *testing.T, trust pqFixtureTrust, sel pmSelection, g pqFixtureGraph) ([]byte, error) {
	if !fixtureToken(sel.Deployment) || !fixtureToken(sel.Branch) || sel.Scope != "full-history" || sel.Generation == 0 || sel.Previous == (fixtureDigest{}) || len(g.packets) == 0 || len(g.packets) > 128 || len(g.snapshots) != len(trust.history.Snapshots) || len(g.snapshots) > 128 {
		return nil, errRevision
	}
	m := pmBody{Domain: pmContext, Version: 1, Selection: sel, Object: trust.history.Scope, Genesis: trust.history.Genesis, Head: trust.history.Head, Current: trust.history.Current}
	seen := map[fixtureDigest]bool{}
	remaining := portableSourceLimit
	for _, p := range g.packets {
		r, e := fixtureDecodeRevision(p.packet.Body)
		if e != nil || len(p.packet.Ciphertext) == 0 || len(p.packet.Ciphertext) > remaining || len(p.revisionSig) != pqSignatureBytes || len(p.evidenceSig) != pqSignatureBytes {
			return nil, errRevision
		}
		id, ct := sha512.Sum384(p.packet.Body), sha512.Sum384(p.packet.Ciphertext)
		if seen[id] || ct != r.ciphertext || id != p.packet.Evidence.Revision {
			return nil, errRevision
		}
		seen[id] = true
		remaining -= len(p.packet.Ciphertext)
		m.Revisions = append(m.Revisions, pmRevision{id, ct, faHash(p.packet.Evidence), sha512.Sum384(p.revisionSig), sha512.Sum384(p.evidenceSig), len(p.packet.Ciphertext)})
	}
	for id, sig := range g.snapshots {
		s, ok := trust.history.Snapshots[id]
		if !ok || faHash(s) != id || len(sig) != pqSignatureBytes {
			return nil, errRevision
		}
		m.Snapshots = append(m.Snapshots, pmSnapshot{id, sha512.Sum384(sig)})
	}
	sort.Slice(m.Revisions, func(i, j int) bool { return bytes.Compare(m.Revisions[i].ID[:], m.Revisions[j].ID[:]) < 0 })
	sort.Slice(m.Snapshots, func(i, j int) bool { return bytes.Compare(m.Snapshots[i].ID[:], m.Snapshots[j].ID[:]) < 0 })
	b := pqRecord(t, m)
	if len(b) > 16384 {
		return nil, errRevision
	}
	return b, nil
}

// Pin is external fixture state, not a digest learned from a received file.
// Compare reconstructed body before expensive signature/graph verification.
// A verified historic graph never grants a live export capability.
func pmVerify(t *testing.T, p pqFixtureProvider, trust pmTrust, m pmEnvelope, g pqFixtureGraph, live func() bool) bool {
	if live == nil || !live() || len(m.body) == 0 || len(m.body) > 16384 || sha512.Sum384(m.body) != trust.anchor {
		return false
	}
	body, e := pmBuild(t, trust.graph, trust.selection, g)
	if e != nil || !bytes.Equal(body, m.body) || !p.verify(t, trust.key, pmContext, m.body, m.signature) || !p.graph(t, trust.graph, g) {
		return false
	}
	return live()
}

func TestPublishedPortablePQManifest(t *testing.T) {
	p := newPQFixtureProvider(t)
	authority, apub := p.key(t, "ML-DSA-87", "authority")
	writer, wpub := p.key(t, "ML-DSA-87", "writer")
	reader, rpub := p.key(t, "ML-DSA-87", "reader")
	manifest, mpub := p.key(t, "ML-DSA-87", "manifest")
	f := faSetup(t)
	gt := pqFixtureTrust{f.trust, apub, map[string][]byte{"oldwriter": wpub, "reader": rpub}}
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
	sel := pmSelection{"deployment1", "main", "full-history", 4, fixtureRepeat(17)}
	body, e := pmBuild(t, gt, sel, g)
	if e != nil {
		t.Fatal(e)
	}
	m := pmEnvelope{body, p.sign(t, manifest, pmContext, body)}
	trust := pmTrust{gt, sel, mpub, sha512.Sum384(body)}
	live := func() bool { return faLive(f.trust, f.current, 23, f.reader, "reader", true, faRead) }
	if !pmVerify(t, p, trust, m, g, live) {
		t.Fatal("valid signed manifest refused")
	}
	t.Logf("manifest body=%d bytes, revisions=%d snapshots=%d", len(body), len(g.packets), len(g.snapshots))
	t.Run("reordered transport", func(t *testing.T) {
		x := g
		x.packets = []pqFixturePacket{g.packets[3], g.packets[0], g.packets[2], g.packets[1]}
		if !pmVerify(t, p, trust, m, x, live) {
			t.Fatal("order changed identity")
		}
	})
	for _, tc := range []struct {
		name   string
		mutate func(*pqFixtureGraph)
	}{
		{"missing revision", func(x *pqFixtureGraph) { x.packets = x.packets[1:] }},
		{"extra revision", func(x *pqFixtureGraph) { x.packets = append(x.packets, x.packets[0]) }},
		{"duplicate revision", func(x *pqFixtureGraph) { x.packets[1] = x.packets[0] }},
		{"missing snapshot", func(x *pqFixtureGraph) { delete(x.snapshots, f.old) }},
		{"ciphertext substitution", func(x *pqFixtureGraph) { x.packets[0].packet.Ciphertext = x.packets[1].packet.Ciphertext }},
		{"evidence changed", func(x *pqFixtureGraph) { x.packets[0].packet.Evidence.Seq++ }},
		{"revision signature changed", func(x *pqFixtureGraph) {
			x.packets[0].revisionSig = bytes.Clone(x.packets[0].revisionSig)
			x.packets[0].revisionSig[0] ^= 1
		}},
		{"evidence signature changed", func(x *pqFixtureGraph) {
			x.packets[0].evidenceSig = bytes.Clone(x.packets[0].evidenceSig)
			x.packets[0].evidenceSig[0] ^= 1
		}},
		{"snapshot signature changed", func(x *pqFixtureGraph) { s := bytes.Clone(x.snapshots[f.old]); s[0] ^= 1; x.snapshots[f.old] = s }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			x := pqFixtureGraph{append([]pqFixturePacket(nil), g.packets...), map[fixtureDigest][]byte{}}
			for k, v := range g.snapshots {
				x.snapshots[k] = v
			}
			tc.mutate(&x)
			if pmVerify(t, p, trust, m, x, live) {
				t.Fatal("changed graph accepted")
			}
		})
	}
	for _, tc := range []struct {
		name   string
		mutate func(*pmSelection)
	}{
		{"wrong deployment", func(s *pmSelection) { s.Deployment = "other" }},
		{"wrong branch", func(s *pmSelection) { s.Branch = "other" }},
		{"old generation", func(s *pmSelection) { s.Generation-- }},
		{"wrong predecessor", func(s *pmSelection) { s.Previous[0] ^= 1 }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := sel
			tc.mutate(&s)
			b, e := pmBuild(t, gt, s, g)
			if e != nil {
				t.Fatal(e)
			}
			wrong := pmEnvelope{b, p.sign(t, manifest, pmContext, b)}
			if !p.verify(t, mpub, pmContext, b, wrong.signature) {
				t.Fatal("fixture signature failed")
			}
			if pmVerify(t, p, trust, wrong, g, live) {
				t.Fatal("stale or wrong selection accepted")
			}
			// Even if the anchor is updated, independently selected context stays fixed.
			x := trust
			x.anchor = sha512.Sum384(b)
			if pmVerify(t, p, x, wrong, g, live) {
				t.Fatal("anchor bypassed selection")
			}
		})
	}
	t.Run("valid signature for incomplete graph", func(t *testing.T) {
		x := g
		x.packets = g.packets[1:]
		b, e := pmBuild(t, gt, sel, x)
		if e != nil {
			t.Fatal(e)
		}
		wrong := pmEnvelope{b, p.sign(t, manifest, pmContext, b)}
		pin := trust
		pin.anchor = sha512.Sum384(b)
		if pmVerify(t, p, pin, wrong, x, live) {
			t.Fatal("signed omission bypassed closure")
		}
	})
	t.Run("wrong manifest role and context", func(t *testing.T) {
		for _, sig := range [][]byte{p.sign(t, authority, pmContext, body), p.sign(t, manifest, pqRevisionContext, body)} {
			if pmVerify(t, p, trust, pmEnvelope{body, sig}, g, live) {
				t.Fatal("wrong signer/context accepted")
			}
		}
	})
	t.Run("modified manifest", func(t *testing.T) {
		b := bytes.Clone(body)
		b[0] ^= 1
		if pmVerify(t, p, trust, pmEnvelope{b, m.signature}, g, live) {
			t.Fatal("tamper accepted")
		}
	})
	t.Run("live authorization denied or revoked", func(t *testing.T) {
		if pmVerify(t, p, trust, m, g, func() bool { return false }) {
			t.Fatal("denied read accepted")
		}
		n := 0
		if pmVerify(t, p, trust, m, g, func() bool { n++; return n == 1 }) || n != 2 {
			t.Fatal("revocation ignored", n)
		}
	})
}
