//go:build linux

package opentdfbridge

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"testing"
)

func bindingFixture(t *testing.T, q objectPlanRequest, before, after []byte) objectSelection {
	t.Helper()
	p, e := planObjects(q, before, after)
	if e != nil {
		t.Fatal(e)
	}
	defer p.clear()
	s := objectSelection{q, map[objectSourceKey]objectPrior{}, map[objectSourceKey]objectTarget{}}
	for i, c := range p.changes {
		target := objectTarget{fmt.Sprintf("%032x", i+1), objectProtection{fixtureRepeat(1), fixtureRepeat(2), fixtureRepeat(3), fixtureRepeat(4), fixtureRepeat(5), 1}}
		if c.kind != "create" {
			s.current[c.key] = objectPrior{target, fixtureRepeat(byte(i + 10)), fixtureRepeat(byte(i + 100))}
		}
		if c.kind != "remove" {
			s.desired[c.key] = target
		}
	}
	return s
}
func bindingFresh(context.Context, objectPlanRequest) bool                { return true }
func bindingPermit(context.Context, objectPlanRequest, objectIntent) bool { return true }
func bindingKey(t *testing.T, s objectSelection, id string) objectSourceKey {
	t.Helper()
	for k := range s.desired {
		if k.id == id && k.kind == "block" {
			return k
		}
	}
	t.Fatal("key missing")
	return objectSourceKey{}
}
func TestPublishedObjectBindingContext(t *testing.T) {
	ctx := context.Background()
	data, id := textPartsFixture(t)
	q := planRequest(id, "bento/type")
	for _, tc := range []struct {
		name string
		edit func(*objectProtection)
	}{
		{"policy", func(p *objectProtection) { p.policy[0] ^= 1 }}, {"label", func(p *objectProtection) { p.label[0] ^= 1 }}, {"recipient", func(p *objectProtection) { p.recipient[0] ^= 1 }}, {"key", func(p *objectProtection) { p.key[0] ^= 1 }}, {"profile", func(p *objectProtection) { p.profile[0] ^= 1 }}, {"epoch", func(p *objectProtection) { p.epoch++ }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := bindingFixture(t, q, data, data)
			k := bindingKey(t, s, "private")
			target := s.desired[k]
			tc.edit(&target.protection)
			s.desired[k] = target
			p, e := bindObjectPlan(ctx, q, data, data, s, bindingFresh, bindingPermit)
			if e != nil {
				t.Fatal(e)
			}
			defer p.clear()
			n := 0
			for _, c := range p.changes {
				if c.intent.key == k {
					n++
					if c.intent.action != "reprotect" || c.intent.target != target || c.intent.prior != s.current[k] || !bytes.Contains(c.data, []byte("ALICE SYNTHETIC SECRET")) {
						t.Fatal("missing reprotection")
					}
				} else if c.intent.action != "reuse" || c.data != nil {
					t.Fatal("unrelated data staged")
				}
			}
			if n != 1 {
				t.Fatal(n)
			}
		})
	}
}
func TestPublishedObjectBindingOperations(t *testing.T) {
	ctx := context.Background()
	data, id := textPartsFixture(t)
	q := planRequest(id, "bento/type")
	t.Run("edit plus protection needs both grants", func(t *testing.T) {
		after := bytes.Replace(data, []byte("ALICE SYNTHETIC SECRET"), []byte("ALICE SYNTHETIC UPDATE"), 1)
		s := bindingFixture(t, q, data, after)
		k := bindingKey(t, s, "private")
		target := s.desired[k]
		target.protection.epoch++
		s.desired[k] = target
		for _, denied := range []string{"update", "reprotect", "reuse"} {
			if p, e := bindObjectPlan(ctx, q, data, after, s, bindingFresh, func(_ context.Context, _ objectPlanRequest, i objectIntent) bool { return i.action != denied }); e == nil || p != nil {
				t.Fatal("accepted denied", denied)
			}
		}
		p, e := bindObjectPlan(ctx, q, data, after, s, bindingFresh, bindingPermit)
		if e != nil {
			t.Fatal(e)
		}
		defer p.clear()
		for _, c := range p.changes {
			if c.intent.key == k {
				if c.intent.action != "update" || !bytes.Contains(c.data, []byte("ALICE SYNTHETIC UPDATE")) {
					t.Fatal("wrong content")
				}
				return
			}
		}
		t.Fatal("missing edit")
	})
	t.Run("create remove and root update", func(t *testing.T) {
		var d map[string]any
		if e := json.Unmarshal(data, &d); e != nil {
			t.Fatal(e)
		}
		d["body"].([]any)[1] = map[string]any{"id": "new-block", "kind": "para", "text": "Replacement"}
		after, e := json.Marshal(d)
		if e != nil {
			t.Fatal(e)
		}
		s := bindingFixture(t, q, data, after)
		for _, denied := range []string{"create", "remove", "update"} {
			if p, e := bindObjectPlan(ctx, q, data, after, s, bindingFresh, func(_ context.Context, _ objectPlanRequest, i objectIntent) bool { return i.action != denied }); e == nil || p != nil {
				t.Fatal("denial bypass", denied)
			}
		}
		p, e := bindObjectPlan(ctx, q, data, after, s, bindingFresh, bindingPermit)
		if e != nil {
			t.Fatal(e)
		}
		defer p.clear()
		counts := map[string]int{}
		for _, c := range p.changes {
			counts[c.intent.action]++
			if c.intent.action == "remove" && c.data != nil {
				t.Fatal("removed content retained")
			}
		}
		if counts["create"] != 1 || counts["remove"] != 1 || counts["update"] != 1 || counts["reuse"] != 4 {
			t.Fatal(counts)
		}
		removed := objectSourceKey{q.workspace, q.document, q.format, "block", "", "private"}
		newKey := bindingKey(t, s, "new-block")
		target := s.desired[newKey]
		target.id = s.current[removed].target.id
		s.desired[newKey] = target
		if p, e := bindObjectPlan(ctx, q, data, after, s, bindingFresh, bindingPermit); e == nil || p != nil {
			t.Fatal("reassigned removed identity")
		}
	})
	t.Run("explicit creation", func(t *testing.T) {
		create := q
		create.base = ""
		s := bindingFixture(t, create, nil, data)
		p, e := bindObjectPlan(ctx, create, nil, data, s, bindingFresh, bindingPermit)
		if e != nil {
			t.Fatal(e)
		}
		defer p.clear()
		if len(p.changes) != 6 {
			t.Fatal(len(p.changes))
		}
		for _, c := range p.changes {
			if c.intent.action != "create" || len(c.data) == 0 {
				t.Fatal("missing create")
			}
		}
	})
}
func TestPublishedObjectBindingReject(t *testing.T) {
	ctx := context.Background()
	data, id := textPartsFixture(t)
	q := planRequest(id, "bento/type")
	for _, tc := range []struct {
		name string
		edit func(*objectSelection, objectSourceKey, objectSourceKey)
	}{
		{"stale base", func(s *objectSelection, k, j objectSourceKey) { s.request.base = fmt.Sprintf("%032x", 100) }},
		{"wrong operation", func(s *objectSelection, k, j objectSourceKey) { s.request.operation = fmt.Sprintf("%032x", 100) }},
		{"missing prior", func(s *objectSelection, k, j objectSourceKey) { delete(s.current, k) }},
		{"missing target", func(s *objectSelection, k, j objectSourceKey) { delete(s.desired, k) }},
		{"extra prior", func(s *objectSelection, k, j objectSourceKey) { x := k; x.id = "extra"; s.current[x] = s.current[k] }},
		{"extra target", func(s *objectSelection, k, j objectSourceKey) { x := k; x.id = "extra"; s.desired[x] = s.desired[k] }},
		{"changed stable identity", func(s *objectSelection, k, j objectSourceKey) {
			x := s.desired[k]
			x.id = fmt.Sprintf("%032x", 100)
			s.desired[k] = x
		}},
		{"duplicate identity", func(s *objectSelection, k, j objectSourceKey) {
			x := s.desired[k]
			x.id = s.desired[j].id
			s.desired[k] = x
		}},
		{"duplicate revision", func(s *objectSelection, k, j objectSourceKey) {
			x := s.current[k]
			x.revision = s.current[j].revision
			s.current[k] = x
		}},
		{"duplicate ciphertext", func(s *objectSelection, k, j objectSourceKey) {
			x := s.current[k]
			x.ciphertext = s.current[j].ciphertext
			s.current[k] = x
		}},
		{"missing revision", func(s *objectSelection, k, j objectSourceKey) {
			x := s.current[k]
			x.revision = [48]byte{}
			s.current[k] = x
		}},
		{"missing ciphertext", func(s *objectSelection, k, j objectSourceKey) {
			x := s.current[k]
			x.ciphertext = [48]byte{}
			s.current[k] = x
		}},
		{"missing policy", func(s *objectSelection, k, j objectSourceKey) {
			x := s.desired[k]
			x.protection.policy = [48]byte{}
			s.desired[k] = x
		}},
		{"zero epoch", func(s *objectSelection, k, j objectSourceKey) {
			x := s.desired[k]
			x.protection.epoch = 0
			s.desired[k] = x
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := bindingFixture(t, q, data, data)
			tc.edit(&s, bindingKey(t, s, "private"), bindingKey(t, s, "intro"))
			if p, e := bindObjectPlan(ctx, q, data, data, s, bindingFresh, bindingPermit); e == nil || p != nil {
				t.Fatal("invalid binding")
			}
		})
	}
	s := bindingFixture(t, q, data, data)
	t.Run("freshness lost", func(t *testing.T) {
		n := 0
		if p, e := bindObjectPlan(ctx, q, data, data, s, func(context.Context, objectPlanRequest) bool { n++; return n < 3 }, bindingPermit); e == nil || p != nil {
			t.Fatal("stale selection accepted")
		}
	})
	t.Run("permission revoked after first pass", func(t *testing.T) {
		n := 0
		if p, e := bindObjectPlan(ctx, q, data, data, s, bindingFresh, func(context.Context, objectPlanRequest, objectIntent) bool { n++; return n <= 6 }); e == nil || p != nil || n != 7 {
			t.Fatal("revoked", n, e)
		}
	})
	t.Run("cancelled", func(t *testing.T) {
		c, cancel := context.WithCancel(ctx)
		cancel()
		if p, e := bindObjectPlan(c, q, data, data, s, bindingFresh, bindingPermit); e == nil || p != nil {
			t.Fatal("cancelled accepted")
		}
	})
}
func TestPublishedObjectBindingSlides(t *testing.T) {
	ctx := context.Background()
	data := slidePartsFixture(t)
	q := planRequest("sample-deck", "bento/slides")
	after := bytes.Replace(data, []byte("ALICE SAMPLE NOTES"), []byte("ALICE UPDATED NOTES"), 1)
	s := bindingFixture(t, q, data, after)
	p, e := bindObjectPlan(ctx, q, data, after, s, bindingFresh, bindingPermit)
	if e != nil {
		t.Fatal(e)
	}
	defer p.clear()
	n := 0
	for _, c := range p.changes {
		if c.intent.action == "update" {
			n++
			if c.intent.key.kind != "notes" {
				t.Fatal(c.intent.key)
			}
		} else if c.intent.action != "reuse" || c.data != nil {
			t.Fatal("wrong reuse")
		}
	}
	if n != 1 {
		t.Fatal(n)
	}
}
