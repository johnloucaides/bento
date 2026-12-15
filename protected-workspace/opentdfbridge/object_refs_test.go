//go:build linux

package opentdfbridge

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"testing"
)

func refSetup(t *testing.T, q objectPlanRequest, before, after []byte) (objectSelection, *stageFixture, objectBlobStore) {
	t.Helper()
	s, f := stageSetup(t, q, before, after)
	store := blobFixture(t)
	for k, p := range s.current {
		if created, e := store.put(context.Background(), p.ciphertext, f.stored[k]); e != nil || !created {
			t.Fatal(e)
		}
	}
	return s, f, store
}
func TestPublishedObjectRefsIncremental(t *testing.T) {
	ctx := context.Background()
	data := slidePartsFixture(t)
	q := planRequest("sample-deck", "bento/slides")
	after := bytes.Replace(data, []byte("ALICE SAMPLE NOTES"), []byte("ALICE UPDATED NOTES"), 1)
	s, f, store := refSetup(t, q, data, after)
	cut, e := persistObjectRefs(ctx, store, q, data, after, s, bindingFresh, bindingPermit, f)
	if e != nil || len(cut.refs) != 10 {
		t.Fatal(e)
	}
	n, size := 0, 0
	for _, r := range cut.refs {
		if r.intent.action == "update" {
			n++
			size += r.size
		} else if r.intent.action != "reuse" || r.digest != r.intent.prior.ciphertext || r.size != r.priorSize {
			t.Fatal("invalid reuse")
		}
	}
	files, e := os.ReadDir(store.dir)
	if e != nil || n != 1 || size != 49 || len(files) != 11 || f.seals != 1 {
		t.Fatal(n, size, len(files), e)
	}
	if e = verifyObjectRefs(ctx, objectBlobStore{store.dir, store.workspace}, s, cut); e != nil {
		t.Fatal(e)
	}
	t.Logf("complete references=%d new ciphertext=%d retained files=%d", len(cut.refs), size, len(files))
}
func TestPublishedObjectRefsReject(t *testing.T) {
	ctx := context.Background()
	data, id := textPartsFixture(t)
	q := planRequest(id, "bento/type")
	after := bytes.Replace(data, []byte("ALICE SYNTHETIC SECRET"), []byte("ALICE SYNTHETIC UPDATE"), 1)
	s, f, store := refSetup(t, q, data, after)
	cut, e := persistObjectRefs(ctx, store, q, data, after, s, bindingFresh, bindingPermit, f)
	if e != nil {
		t.Fatal(e)
	}
	for _, tc := range []struct {
		name string
		edit func(*pendingObjectSet)
	}{
		{"missing row", func(c *pendingObjectSet) { c.refs = c.refs[1:] }},
		{"duplicate row", func(c *pendingObjectSet) { c.refs = append(c.refs, c.refs[0]) }},
		{"substituted source", func(c *pendingObjectSet) { c.refs[0].intent.key.id = "other" }},
		{"wrong target", func(c *pendingObjectSet) { c.refs[0].intent.target.protection.epoch++ }},
		{"wrong prior", func(c *pendingObjectSet) { c.refs[0].intent.prior.revision[0] ^= 1 }},
		{"wrong size", func(c *pendingObjectSet) { c.refs[0].size++ }},
		{"wrong prior size", func(c *pendingObjectSet) { c.refs[0].priorSize++ }},
		{"wrong digest", func(c *pendingObjectSet) { c.refs[0].digest[0] ^= 1 }},
		{"old ciphertext as new", func(c *pendingObjectSet) {
			for i := range c.refs {
				r := &c.refs[i]
				if r.intent.action == "update" {
					r.digest = r.intent.prior.ciphertext
					r.size = r.priorSize
				}
			}
		}},
		{"wrong base", func(c *pendingObjectSet) { c.request.base = "other" }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			x := *cut
			x.refs = append([]persistentObjectRef(nil), cut.refs...)
			tc.edit(&x)
			if verifyObjectRefs(ctx, store, s, &x) == nil {
				t.Fatal("invalid reference set accepted")
			}
		})
	}
	t.Run("wrong workspace", func(t *testing.T) {
		x := store
		x.workspace = "other"
		if verifyObjectRefs(ctx, x, s, cut) == nil {
			t.Fatal("wrong scope")
		}
	})
	t.Run("missing new ciphertext", func(t *testing.T) {
		for _, r := range cut.refs {
			if r.intent.action == "update" {
				if e := os.Remove(store.path(r.digest)); e != nil {
					t.Fatal(e)
				}
				break
			}
		}
		if verifyObjectRefs(ctx, store, s, cut) == nil {
			t.Fatal("missing blob accepted")
		}
	})
}
func TestPublishedObjectRefsLifecycle(t *testing.T) {
	ctx := context.Background()
	data, id := textPartsFixture(t)
	q := planRequest(id, "bento/type")
	t.Run("creation", func(t *testing.T) {
		q := q
		q.base = ""
		s, f, store := refSetup(t, q, nil, data)
		cut, e := persistObjectRefs(ctx, store, q, nil, data, s, bindingFresh, bindingPermit, f)
		if e != nil || len(cut.refs) != 6 {
			t.Fatal(e)
		}
		for _, r := range cut.refs {
			if r.intent.action != "create" || r.priorSize != 0 {
				t.Fatal(r.intent.action)
			}
		}
	})
	t.Run("tombstone retains prior", func(t *testing.T) {
		var d map[string]any
		if e := json.Unmarshal(data, &d); e != nil {
			t.Fatal(e)
		}
		d["body"].([]any)[1] = map[string]any{"id": "new-block", "kind": "para", "text": "Replacement"}
		after, e := json.Marshal(d)
		if e != nil {
			t.Fatal(e)
		}
		s, f, store := refSetup(t, q, data, after)
		cut, e := persistObjectRefs(ctx, store, q, data, after, s, bindingFresh, bindingPermit, f)
		if e != nil {
			t.Fatal(e)
		}
		n := 0
		for _, r := range cut.refs {
			if r.intent.action == "remove" {
				n++
				if r.size != 0 || r.digest != ([48]byte{}) || r.priorSize == 0 {
					t.Fatal("bad tombstone")
				}
				if _, e = store.read(ctx, r.intent.prior.ciphertext); e != nil {
					t.Fatal(e)
				}
				if e = os.Remove(store.path(r.intent.prior.ciphertext)); e != nil {
					t.Fatal(e)
				}
			}
		}
		if n != 1 || verifyObjectRefs(ctx, store, s, cut) == nil {
			t.Fatal("missing historical dependency accepted")
		}
	})
	t.Run("missing updated predecessor before write", func(t *testing.T) {
		after := bytes.Replace(data, []byte("ALICE SYNTHETIC SECRET"), []byte("ALICE SYNTHETIC UPDATE"), 1)
		s, f, store := refSetup(t, q, data, after)
		k := bindingKey(t, s, "private")
		if e := os.Remove(store.path(s.current[k].ciphertext)); e != nil {
			t.Fatal(e)
		}
		if cut, e := persistObjectRefs(ctx, store, q, data, after, s, bindingFresh, bindingPermit, f); e == nil || cut != nil {
			t.Fatal("missing predecessor accepted")
		}
		files, e := os.ReadDir(store.dir)
		if e != nil || len(files) != 5 {
			t.Fatal(len(files), e)
		}
	})
	t.Run("revoked after ciphertext write", func(t *testing.T) {
		after := bytes.Replace(data, []byte("ALICE SYNTHETIC SECRET"), []byte("ALICE SYNTHETIC UPDATE"), 1)
		s, f, store := refSetup(t, q, data, after)
		fresh := func(context.Context, objectPlanRequest) bool {
			files, e := os.ReadDir(store.dir)
			return e == nil && len(files) == 6
		}
		if cut, e := persistObjectRefs(ctx, store, q, data, after, s, fresh, bindingPermit, f); e == nil || cut != nil {
			t.Fatal("revoked transaction returned")
		}
		files, e := os.ReadDir(store.dir)
		if e != nil || len(files) != 7 {
			t.Fatal("expected unreferenced ciphertext", len(files), e)
		}
	})
}
