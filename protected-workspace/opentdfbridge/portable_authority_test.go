//go:build linux

package opentdfbridge

// Synthetic historical authority decision model, not a signature verifier,
// production grant encoding, trusted clock, or operational capability.
import (
	"context"
	"crypto/sha512"
	"encoding/json"
	"testing"
)

const (
	faRoot uint8 = 1 << iota
	faEdit
	faMerge
	faRead
)

type faScope struct {
	Workspace, Object, Schema, Workload, Device string
	Label                                       fixtureDigest
}
type faGrant struct {
	Parent          fixtureDigest
	Issuer, Subject string
	Scope           faScope
	Ops, Depth      uint8
	Lo, Hi          uint32
	Policy          fixtureDigest
	Epoch           uint32
}
type faSnapshot struct {
	Epoch, Lo, Hi uint32
	Policy        fixtureDigest
	Grants        []faGrant
	Revoked       []fixtureDigest
}
type faEvidence struct {
	Revision, Snapshot fixtureDigest
	Seq, Epoch         uint32
	Op                 uint8
	Device             string
}
type faPacket struct {
	Body, Ciphertext []byte
	Evidence         faEvidence
}
type faTrust struct {
	// These maps represent independent trusted provider output, never input from
	// a portable file. Exact comparison is not ML-DSA verification.
	Snapshots              map[fixtureDigest]faSnapshot
	Anchors                map[fixtureDigest]faEvidence
	Compromised            map[fixtureDigest]bool
	Scope                  faScope
	Genesis, Head, Current fixtureDigest
}

func faHash(v any) fixtureDigest {
	b, e := json.Marshal(v)
	if e != nil {
		panic(e)
	}
	return sha512.Sum384(b)
}
func faPermit(t faTrust, snapshot fixtureDigest, seq uint32, grant fixtureDigest, scope faScope, actor string, op uint8) bool {
	s, ok := t.Snapshots[snapshot]
	if !ok || faHash(s) != snapshot || seq < s.Lo || seq > s.Hi || s.Lo > s.Hi || len(s.Grants) > 128 || len(s.Revoked) > 128 {
		return false
	}
	if op != faRoot && op != faEdit && op != faMerge && op != faRead {
		return false
	}
	grants := map[fixtureDigest]faGrant{}
	for _, g := range s.Grants {
		id := faHash(g)
		if _, ok := grants[id]; ok {
			return false
		}
		grants[id] = g
	}
	revoked := map[fixtureDigest]bool{}
	for _, d := range s.Revoked {
		revoked[d] = true
	}
	g, ok := grants[grant]
	if !ok || g.Subject != actor || g.Scope != scope || scope != t.Scope || g.Ops&op == 0 {
		return false
	}
	seen := map[fixtureDigest]bool{}
	for i := 0; i < 8; i++ {
		if seen[grant] || revoked[grant] || t.Compromised[grant] || g.Policy != s.Policy || g.Epoch != s.Epoch || seq < g.Lo || seq > g.Hi || g.Lo > g.Hi || g.Lo < s.Lo || g.Hi > s.Hi || g.Depth > 7 || g.Ops == 0 || g.Ops & ^uint8(faRoot|faEdit|faMerge|faRead) != 0 || !fixtureToken(g.Subject) || !fixtureToken(g.Issuer) {
			return false
		}
		seen[grant] = true
		if g.Parent == (fixtureDigest{}) {
			return g.Issuer == "fixture-authority"
		}
		p, ok := grants[g.Parent]
		if !ok || p.Subject != g.Issuer || p.Scope != g.Scope || p.Policy != g.Policy || p.Epoch != g.Epoch || p.Depth <= g.Depth || p.Ops&g.Ops != g.Ops || p.Lo > g.Lo || p.Hi < g.Hi {
			return false
		}
		grant, g = g.Parent, p
	}
	return false
}

// History verification returns only success/failure, never an access handle.
// One complete object DAG, anchored head and genesis; transport order is free.
// No content opening or decryption, and no merge-semantic/approval validation.
func faHistory(ctx context.Context, t faTrust, packets []faPacket) error {
	if e := ctx.Err(); e != nil {
		return e
	}
	if len(packets) == 0 || len(packets) > 128 {
		return errRevision
	}
	type entry struct {
		r fixtureCanonicalRevision
		e faEvidence
	}
	nodes := map[fixtureDigest]entry{}
	remaining := portableSourceLimit
	for _, p := range packets {
		if e := ctx.Err(); e != nil {
			return e
		}
		r, e := fixtureDecodeRevision(p.Body)
		if e != nil {
			return e
		}
		id := sha512.Sum384(p.Body)
		if _, ok := nodes[id]; ok {
			return errRevision
		}
		a, ok := t.Anchors[id]
		if !ok || a != p.Evidence || a.Revision != id {
			return errPermission
		}
		s, ok := t.Snapshots[a.Snapshot]
		if !ok || a.Epoch != s.Epoch || r.policy != s.Policy {
			return errPermission
		}
		scope := faScope{r.workspace, r.object, r.schema, r.workload, a.Device, r.label}
		ops := []uint8{faRoot, faEdit, faMerge}
		if a.Op != ops[len(r.parents)] || !faPermit(t, a.Snapshot, a.Seq, r.grant, scope, r.actor, a.Op) {
			return errPermission
		}
		if len(p.Ciphertext) == 0 || len(p.Ciphertext) > remaining || sha512.Sum384(p.Ciphertext) != r.ciphertext {
			return errRevision
		}
		remaining -= len(p.Ciphertext)
		nodes[id] = entry{r, a}
	}
	seen := map[fixtureDigest]bool{}
	var visit func(fixtureDigest) bool
	visit = func(id fixtureDigest) bool {
		if seen[id] {
			return true
		}
		n, ok := nodes[id]
		if !ok {
			return false
		}
		if len(n.r.parents) == 0 && id != t.Genesis {
			return false
		}
		for _, p := range n.r.parents {
			parent, ok := nodes[p]
			if !ok || parent.e.Seq >= n.e.Seq || parent.e.Epoch > n.e.Epoch || !visit(p) {
				return false
			}
		}
		seen[id] = true
		return true
	}
	if !visit(t.Head) || len(seen) != len(nodes) || !seen[t.Genesis] {
		return errRevision
	}
	return ctx.Err()
}

// Live grant is separately checked against externally selected current snapshot.
// fresh is synthetic trusted provider state, not a guest supplied assertion.
func faLive(t faTrust, snapshot fixtureDigest, seq uint32, grant fixtureDigest, actor string, fresh bool, op uint8) bool {
	return fresh && snapshot == t.Current && faPermit(t, snapshot, seq, grant, t.Scope, actor, op)
}

type faFixture struct {
	trust          faTrust
	packets        []faPacket
	old, current   fixtureDigest
	writer, reader fixtureDigest
	child          faGrant
}

func faSetup(t *testing.T) faFixture {
	t.Helper()
	scope := faScope{"w", "o", "bento.type.fixture.v1", "bento", "device1", fixtureRepeat(5)}
	root := faGrant{Issuer: "fixture-authority", Subject: "delegator", Scope: scope, Ops: faRoot | faEdit | faMerge, Depth: 2, Lo: 10, Hi: 19, Policy: fixtureRepeat(4), Epoch: 7}
	child := root
	child.Parent = faHash(root)
	child.Issuer = root.Subject
	child.Subject = "oldwriter"
	child.Depth = 1
	child.Lo = 11
	child.Hi = 18
	reader := faGrant{Issuer: "fixture-authority", Subject: "reader", Scope: scope, Ops: faRead | faMerge, Lo: 20, Hi: 29, Policy: fixtureRepeat(9), Epoch: 9}
	old := faSnapshot{7, 10, 19, root.Policy, []faGrant{root, child}, nil}
	now := faSnapshot{9, 20, 29, reader.Policy, []faGrant{reader}, []fixtureDigest{faHash(child)}}
	f := faFixture{old: faHash(old), current: faHash(now), writer: faHash(child), reader: faHash(reader), child: child}
	f.trust = faTrust{Snapshots: map[fixtureDigest]faSnapshot{f.old: old, f.current: now}, Anchors: map[fixtureDigest]faEvidence{}, Compromised: map[fixtureDigest]bool{}, Scope: scope, Current: f.current}
	add := func(parents []fixtureDigest, seq uint32, op uint8, actor string, g, snap fixtureDigest) fixtureDigest {
		s := f.trust.Snapshots[snap]
		ct := []byte{byte(seq), 0xAA}
		r := fixtureCanonicalRevision{scope.Workspace, scope.Object, scope.Schema, parents, sha512.Sum384(ct), s.Policy, scope.Label, actor, scope.Workload, g}
		body, e := fixtureCanonicalBody(r)
		if e != nil {
			t.Fatal(e)
		}
		id := sha512.Sum384(body)
		a := faEvidence{id, snap, seq, s.Epoch, op, scope.Device}
		f.trust.Anchors[id] = a
		f.packets = append(f.packets, faPacket{body, ct, a})
		return id
	}
	genesis := add(nil, 11, faRoot, "oldwriter", f.writer, f.old)
	left := add([]fixtureDigest{genesis}, 12, faEdit, "oldwriter", f.writer, f.old)
	right := add([]fixtureDigest{genesis}, 13, faEdit, "oldwriter", f.writer, f.old)
	head := add([]fixtureDigest{left, right}, 22, faMerge, "reader", f.reader, f.current)
	f.trust.Genesis = genesis
	f.trust.Head = head
	return f
}
func TestPublishedPortableHistoricalAuthority(t *testing.T) {
	ctx := context.Background()
	f := faSetup(t)
	if e := faHistory(ctx, f.trust, f.packets); e != nil {
		t.Fatal(e)
	}
	reversed := []faPacket{f.packets[3], f.packets[2], f.packets[1], f.packets[0]}
	if e := faHistory(ctx, f.trust, reversed); e != nil {
		t.Fatal(e)
	}
	if !faLive(f.trust, f.current, 23, f.reader, "reader", true, faRead) || faLive(f.trust, f.old, 12, f.writer, "oldwriter", true, faEdit) || faLive(f.trust, f.current, 23, f.reader, "reader", false, faRead) || faLive(f.trust, f.current, 23, f.writer, "oldwriter", true, faEdit) {
		t.Fatal("live authority confusion")
	}
	for _, tc := range []struct {
		name   string
		mutate func(*faFixture)
	}{
		{"missing evidence", func(f *faFixture) { delete(f.trust.Anchors, f.trust.Head) }},
		{"changed sequence", func(f *faFixture) { f.packets[1].Evidence.Seq++ }},
		{"missing snapshot", func(f *faFixture) { delete(f.trust.Snapshots, f.old) }},
		{"substituted snapshot", func(f *faFixture) { f.trust.Snapshots[f.old] = f.trust.Snapshots[f.current] }},
		{"compromised child", func(f *faFixture) { f.trust.Compromised[f.writer] = true }},
		{"compromised ancestor", func(f *faFixture) { f.trust.Compromised[f.child.Parent] = true }},
		{"missing parent", func(f *faFixture) { f.packets = append(f.packets[:1], f.packets[2:]...) }},
		{"duplicate record", func(f *faFixture) { f.packets = append(f.packets, f.packets[0]) }},
		{"wrong selected head", func(f *faFixture) { f.trust.Head = f.trust.Genesis }},
		{"wrong genesis", func(f *faFixture) { f.trust.Genesis = f.trust.Head }},
		{"ciphertext tamper", func(f *faFixture) { f.packets[1].Ciphertext[0] ^= 1 }},
		{"ciphertext substitution", func(f *faFixture) { f.packets[1].Ciphertext = f.packets[2].Ciphertext }},
		{"body tamper", func(f *faFixture) { f.packets[1].Body[30] ^= 1 }},
		{"wrong anchored epoch", func(f *faFixture) {
			p := &f.packets[1]
			p.Evidence.Epoch = 9
			f.trust.Anchors[p.Evidence.Revision] = p.Evidence
		}},
		{"wrong anchored operation", func(f *faFixture) {
			p := &f.packets[1]
			p.Evidence.Op = faMerge
			f.trust.Anchors[p.Evidence.Revision] = p.Evidence
		}},
		{"wrong anchored device", func(f *faFixture) {
			p := &f.packets[1]
			p.Evidence.Device = "other"
			f.trust.Anchors[p.Evidence.Revision] = p.Evidence
		}},
		{"expired anchored sequence", func(f *faFixture) {
			p := &f.packets[1]
			p.Evidence.Seq = 19
			f.trust.Anchors[p.Evidence.Revision] = p.Evidence
		}},
		{"parent sequence rollback", func(f *faFixture) {
			p := &f.packets[1]
			p.Evidence.Seq = 11
			f.trust.Anchors[p.Evidence.Revision] = p.Evidence
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := faSetup(t)
			tc.mutate(&f)
			if faHistory(ctx, f.trust, f.packets) == nil {
				t.Fatal("accepted invalid history")
			}
		})
	}
}

func TestPublishedPortableDelegationAttenuation(t *testing.T) {
	for _, tc := range []struct {
		name   string
		mutate func(*faGrant, *faGrant, *faSnapshot)
	}{
		{"wrong issuer", func(p, c *faGrant, s *faSnapshot) { c.Issuer = "other" }},
		{"expanded operations", func(p, c *faGrant, s *faSnapshot) { p.Ops = faRoot; c.Ops = faRoot | faEdit }},
		{"expanded lifetime", func(p, c *faGrant, s *faSnapshot) { p.Hi = 17; c.Hi = 18 }},
		{"expanded depth", func(p, c *faGrant, s *faSnapshot) { c.Depth = p.Depth }},
		{"wrong policy", func(p, c *faGrant, s *faSnapshot) { c.Policy = fixtureRepeat(99) }},
		{"wrong scope", func(p, c *faGrant, s *faSnapshot) { p.Scope.Object = "other" }},
		{"wrong epoch", func(p, c *faGrant, s *faSnapshot) { c.Epoch++ }},
		{"untrusted root", func(p, c *faGrant, s *faSnapshot) { p.Issuer = "other" }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := faSetup(t)
			s := f.trust.Snapshots[f.old]
			p, c := s.Grants[0], s.Grants[1]
			tc.mutate(&p, &c, &s)
			c.Parent = faHash(p)
			s.Grants = []faGrant{p, c}
			id := faHash(s)
			f.trust.Snapshots[id] = s
			if faPermit(f.trust, id, 12, faHash(c), f.trust.Scope, c.Subject, faRoot) {
				t.Fatal("invalid delegation")
			}
		})
	}
	t.Run("prospective revocation in current snapshot", func(t *testing.T) {
		f := faSetup(t)
		s := f.trust.Snapshots[f.old]
		s.Revoked = []fixtureDigest{f.child.Parent}
		id := faHash(s)
		f.trust.Snapshots[id] = s
		f.trust.Current = id
		if faLive(f.trust, id, 12, f.writer, "oldwriter", true, faEdit) {
			t.Fatal("revoked ancestor allowed")
		}
		if faHistory(context.Background(), f.trust, f.packets) != nil {
			t.Fatal("prospective revocation changed history")
		}
	})
}
