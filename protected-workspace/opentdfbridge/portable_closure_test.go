//go:build linux

package opentdfbridge

import (
	"bytes"
	"context"
	"crypto/sha512"
	"fmt"
	"testing"
)

func closureFixture(t *testing.T) portableSource {
	t.Helper()
	h, r, rev := portableFixture(t)
	src, e := h.collectPortableSource(context.Background(), r.Workspace, rev)
	if e != nil {
		t.Fatal(e)
	}
	if src.DocumentID != r.DocumentID || src.Genesis != r.Revision || src.GenesisOperation != r.Operation || src.Format != "bento/type" {
		t.Fatal("missing source identity")
	}
	return src
}
func closurePayloads(src portableSource) []portablePayload {
	out := make([]portablePayload, 0, len(src.Revisions))
	for _, r := range src.Revisions {
		out = append(out, portablePayload{r.Digest, bytes.Clone(r.Ciphertext)})
	}
	return out
}
func TestPublishedPortableClosure(t *testing.T) {
	ctx := context.Background()
	src := closureFixture(t)
	plan, e := freezePortableClosure(ctx, src)
	if e != nil {
		t.Fatal(e)
	}
	if plan.workspace != src.Workspace || plan.head != src.Head || plan.documentID != src.DocumentID || plan.format != src.Format || len(plan.refs) != 2 || plan.refs[1].parent != plan.genesis {
		t.Fatal("incorrect closure")
	}
	valid := closurePayloads(src)
	if e = plan.verifyPayloads(ctx, valid); e != nil {
		t.Fatal(e)
	}
	if e = plan.verifyPayloads(ctx, []portablePayload{valid[1], valid[0]}); e != nil {
		t.Fatal(e)
	}
	t.Run("trusted plan independent of source mutation", func(t *testing.T) {
		original := plan.refs[0]
		src.Revisions[0].ID = "changed"
		src.Revisions[0].Ciphertext[0] ^= 1
		src.Revisions[0].Digest = sha512.Sum384(src.Revisions[0].Ciphertext)
		src.Head = "changed"
		if plan.refs[0] != original || plan.head == src.Head || plan.verifyPayloads(ctx, valid) != nil {
			t.Fatal("plan altered")
		}
	})
	for _, tc := range []struct {
		name   string
		mutate func([]portablePayload) []portablePayload
	}{
		{"missing", func(p []portablePayload) []portablePayload { return p[:1] }},
		{"extra", func(p []portablePayload) []portablePayload { return append(p, p[0]) }},
		{"duplicate", func(p []portablePayload) []portablePayload { p[1] = p[0]; return p }},
		{"swapped content", func(p []portablePayload) []portablePayload { p[0].bytes, p[1].bytes = p[1].bytes, p[0].bytes; return p }},
		{"truncated", func(p []portablePayload) []portablePayload { p[0].bytes = p[0].bytes[:len(p[0].bytes)-1]; return p }},
		{"tampered", func(p []portablePayload) []portablePayload { p[0].bytes[0] ^= 1; return p }},
		{"recomputed digest", func(p []portablePayload) []portablePayload {
			p[0].bytes[0] ^= 1
			p[0].digest = sha512.Sum384(p[0].bytes)
			return p
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := []portablePayload{{valid[0].digest, bytes.Clone(valid[0].bytes)}, {valid[1].digest, bytes.Clone(valid[1].bytes)}}
			if plan.verifyPayloads(ctx, tc.mutate(p)) == nil {
				t.Fatal("invalid payload accepted")
			}
		})
	}
	t.Run("different authorized source", func(t *testing.T) {
		other := closureFixture(t)
		if plan.verifyPayloads(ctx, closurePayloads(other)) == nil {
			t.Fatal("foreign source accepted")
		}
	})
	t.Run("cancelled", func(t *testing.T) {
		c, cancel := context.WithCancel(ctx)
		cancel()
		if plan.verifyPayloads(c, valid) == nil {
			t.Fatal("cancelled accepted")
		}
		if got, e := freezePortableClosure(c, closureFixture(t)); e == nil || got != nil {
			t.Fatal("cancelled plan accepted")
		}
	})
}
func TestPublishedPortableClosureStructure(t *testing.T) {
	ctx := context.Background()
	src := closureFixture(t)
	for _, tc := range []struct {
		name   string
		mutate func(*portableSource)
	}{
		{"wrong genesis", func(s *portableSource) { s.Genesis = s.Head }},
		{"wrong genesis operation", func(s *portableSource) { s.GenesisOperation = s.Revisions[1].Operation }},
		{"missing root", func(s *portableSource) { s.Revisions = s.Revisions[1:] }},
		{"missing head", func(s *portableSource) { s.Revisions = s.Revisions[:1] }},
		{"broken parent", func(s *portableSource) { s.Revisions[1].Parent = "" }},
		{"duplicate id", func(s *portableSource) { s.Revisions[1].ID = s.Revisions[0].ID }},
		{"duplicate operation", func(s *portableSource) { s.Revisions[1].Operation = s.Revisions[0].Operation }},
		{"duplicate digest", func(s *portableSource) {
			s.Revisions[1].Digest = s.Revisions[0].Digest
			s.Revisions[1].Ciphertext = s.Revisions[0].Ciphertext
		}},
		{"unsupported format", func(s *portableSource) { s.Format = "forge/canonical" }},
		{"missing document id", func(s *portableSource) { s.DocumentID = "" }},
		{"oversize history", func(s *portableSource) { s.Revisions = make([]portableRevisionSource, portableSourceRevisions+1) }},
		{"oversize payload", func(s *portableSource) { s.Revisions[0].Ciphertext = make([]byte, portableSourceLimit+1) }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			bad := src
			bad.Revisions = append([]portableRevisionSource(nil), src.Revisions...)
			tc.mutate(&bad)
			if got, e := freezePortableClosure(ctx, bad); e == nil || got != nil {
				t.Fatal("invalid closure accepted")
			}
		})
	}
}
func TestPublishedPortableClosureBounds(t *testing.T) {
	ctx := context.Background()
	src := closureFixture(t)
	src.Revisions = nil
	parent := ""
	// Synthetic structural boundary corpus only, not authenticated envelopes.
	for i := 1; i <= portableSourceRevisions; i++ {
		id := fmt.Sprintf("%032x", i)
		b := []byte(id)
		src.Revisions = append(src.Revisions, portableRevisionSource{ID: id, Parent: parent, Operation: fmt.Sprintf("%032x", i+1000), Digest: sha512.Sum384(b), Ciphertext: b})
		parent = id
	}
	src.Genesis = src.Revisions[0].ID
	src.GenesisOperation = src.Revisions[0].Operation
	src.Head = parent
	plan, e := freezePortableClosure(ctx, src)
	if e != nil || len(plan.refs) != portableSourceRevisions {
		t.Fatal(e)
	}
	if e = plan.verifyPayloads(ctx, closurePayloads(src)); e != nil {
		t.Fatal(e)
	}
	// Aggregate bound with individually smaller entries. The first payload is
	// hashed; the second is refused before hashing because it exceeds remainder.
	src.Revisions = src.Revisions[:2]
	src.Head = src.Revisions[1].ID
	for i := range src.Revisions {
		b := make([]byte, portableSourceLimit/2)
		b[0] = byte(i + 1)
		if i == 1 {
			b = append(b, 1)
		}
		src.Revisions[i].Ciphertext = b
		src.Revisions[i].Digest = sha512.Sum384(b)
	}
	if plan, e = freezePortableClosure(ctx, src); e == nil || plan != nil {
		t.Fatal("aggregate limit not enforced")
	}
}
