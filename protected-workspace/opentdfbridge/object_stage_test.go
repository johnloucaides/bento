//go:build linux

package opentdfbridge

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha512"
	"encoding/json"
	"fmt"
	"testing"
)

// Actual AES-256-GCM fixture, independent context-bound open; not PQ key
// management or admitted provider. The prior store is synthetic in memory.
type stageFixture struct {
	aead                             cipher.AEAD
	stored                           map[objectSourceKey][]byte
	prior                            map[objectSourceKey]objectPrior
	seals, opens, reuses, plainBytes int
	fail                             string
	hook                             func()
}

func stageAAD(q objectPlanRequest, i objectIntent) []byte {
	k, p := i.key, i.target.protection
	b, _ := json.Marshal([]any{q.workspace, q.document, q.format, q.base, q.operation, k.kind, k.slide, k.id, i.action, i.target.id, p.policy, p.label, p.recipient, p.key, p.profile, p.epoch, i.prior.revision, i.prior.ciphertext})
	return b
}
func (f *stageFixture) encrypt(aad, data []byte) ([]byte, error) {
	nonce := make([]byte, f.aead.NonceSize())
	if _, e := rand.Read(nonce); e != nil {
		return nil, e
	}
	return f.aead.Seal(nonce, nonce, data, aad), nil
}
func (f *stageFixture) seal(_ context.Context, q objectPlanRequest, i objectIntent, b []byte) ([]byte, error) {
	f.seals++
	f.plainBytes += len(b)
	if f.fail == "seal" || f.fail == "second seal" && f.seals == 2 {
		return nil, errRevision
	}
	if f.fail == "old ciphertext" {
		return bytes.Clone(f.stored[i.key]), nil
	}
	if f.fail == "wrong plaintext" {
		b = []byte("wrong")
	}
	if f.fail == "wrong context" {
		i.target.protection.epoch++
	}
	out, e := f.encrypt(stageAAD(q, i), b)
	if f.hook != nil {
		f.hook()
	}
	return out, e
}
func (f *stageFixture) openStaged(_ context.Context, q objectPlanRequest, i objectIntent, b []byte) ([]byte, error) {
	f.opens++
	if f.fail == "open" {
		return nil, errRevision
	}
	if f.fail == "tamper" {
		b[len(b)-1] ^= 1
	}
	n := f.aead.NonceSize()
	if len(b) < n {
		return nil, errRevision
	}
	return f.aead.Open(nil, b[:n], b[n:], stageAAD(q, i))
}
func (f *stageFixture) readReuse(_ context.Context, _ objectPlanRequest, i objectIntent) ([]byte, error) {
	f.reuses++
	if f.fail == "missing reuse" || f.prior[i.key] != i.prior {
		return nil, errRevision
	}
	b := bytes.Clone(f.stored[i.key])
	if f.fail == "tamper reuse" && len(b) > 0 {
		b[0] ^= 1
	}
	return b, nil
}
func stageSetup(t *testing.T, q objectPlanRequest, before, after []byte) (objectSelection, *stageFixture) {
	t.Helper()
	s := bindingFixture(t, q, before, after)
	key := make([]byte, 32)
	if _, e := rand.Read(key); e != nil {
		t.Fatal(e)
	}
	block, e := aes.NewCipher(key)
	clear(key)
	if e != nil {
		t.Fatal(e)
	}
	a, e := cipher.NewGCM(block)
	if e != nil {
		t.Fatal(e)
	}
	f := &stageFixture{aead: a, stored: map[objectSourceKey][]byte{}, prior: map[objectSourceKey]objectPrior{}}
	if before == nil {
		return s, f
	}
	parts, e := sourceParts(q, before)
	if e != nil {
		t.Fatal(e)
	}
	defer clearSourceParts(parts)
	for k, p := range s.current {
		// This fixture's trusted in-memory store stands for an already verified
		// provider prior-context lookup. No actual durable prior verification.
		ct, e := f.encrypt([]byte(fmt.Sprintf("%v", k)), parts[k])
		if e != nil {
			t.Fatal(e)
		}
		p.ciphertext = sha512.Sum384(ct)
		s.current[k] = p
		f.prior[k] = p
		f.stored[k] = ct
	}
	return s, f
}
func TestPublishedObjectStageIncremental(t *testing.T) {
	ctx := context.Background()
	data, id := textPartsFixture(t)
	q := planRequest(id, "bento/type")
	after := bytes.Replace(data, []byte("ALICE SYNTHETIC SECRET"), []byte("ALICE SYNTHETIC UPDATE"), 1)
	s, f := stageSetup(t, q, data, after)
	p, e := stageObjects(ctx, q, data, after, s, bindingFresh, bindingPermit, f)
	if e != nil {
		t.Fatal(e)
	}
	defer p.clear()
	if f.seals != 1 || f.opens != 1 || f.reuses != 5 || len(p.changes) != 6 {
		t.Fatal(f.seals, f.opens, f.reuses, len(p.changes))
	}
	for _, c := range p.changes {
		switch c.intent.action {
		case "update":
			if c.intent.key.id != "private" || sha512.Sum384(c.sealed) != c.digest || bytes.Contains(c.sealed, []byte("ALICE SYNTHETIC UPDATE")) {
				t.Fatal("wrong ciphertext")
			}
		case "reuse":
			if c.sealed != nil || c.digest != c.intent.prior.ciphertext {
				t.Fatal("wrong reuse")
			}
		default:
			t.Fatal(c.intent.action)
		}
	}
	t.Logf("seals=%d verified opens=%d verified reuse reads=%d candidate plaintext bytes=%d", f.seals, f.opens, f.reuses, f.plainBytes)
}
func TestPublishedObjectStageChanges(t *testing.T) {
	ctx := context.Background()
	data, id := textPartsFixture(t)
	q := planRequest(id, "bento/type")
	t.Run("create", func(t *testing.T) {
		q := q
		q.base = ""
		s, f := stageSetup(t, q, nil, data)
		p, e := stageObjects(ctx, q, nil, data, s, bindingFresh, bindingPermit, f)
		if e != nil {
			t.Fatal(e)
		}
		defer p.clear()
		if f.seals != 6 || f.opens != 6 || f.reuses != 0 {
			t.Fatal(f.seals, f.opens, f.reuses)
		}
	})
	t.Run("no change", func(t *testing.T) {
		s, f := stageSetup(t, q, data, data)
		p, e := stageObjects(ctx, q, data, data, s, bindingFresh, bindingPermit, f)
		if e != nil {
			t.Fatal(e)
		}
		defer p.clear()
		if f.seals != 0 || f.opens != 0 || f.reuses != 6 {
			t.Fatal(f.seals, f.opens, f.reuses)
		}
	})
	t.Run("reprotect", func(t *testing.T) {
		s, f := stageSetup(t, q, data, data)
		k := bindingKey(t, s, "private")
		target := s.desired[k]
		target.protection.epoch++
		s.desired[k] = target
		p, e := stageObjects(ctx, q, data, data, s, bindingFresh, bindingPermit, f)
		if e != nil {
			t.Fatal(e)
		}
		defer p.clear()
		if f.seals != 1 || f.opens != 1 || f.reuses != 5 {
			t.Fatal(f.seals, f.opens, f.reuses)
		}
		for _, c := range p.changes {
			if c.intent.key == k && c.intent.action != "reprotect" {
				t.Fatal(c.intent.action)
			}
		}
	})
	t.Run("remove", func(t *testing.T) {
		var d map[string]any
		if e := json.Unmarshal(data, &d); e != nil {
			t.Fatal(e)
		}
		d["body"].([]any)[1] = map[string]any{"id": "new-block", "kind": "para", "text": "Replacement"}
		after, e := json.Marshal(d)
		if e != nil {
			t.Fatal(e)
		}
		s, f := stageSetup(t, q, data, after)
		p, e := stageObjects(ctx, q, data, after, s, bindingFresh, bindingPermit, f)
		if e != nil {
			t.Fatal(e)
		}
		defer p.clear()
		if f.seals != 2 || f.opens != 2 || f.reuses != 4 {
			t.Fatal(f.seals, f.opens, f.reuses)
		}
		n := 0
		for _, c := range p.changes {
			if c.intent.action == "remove" {
				n++
				if c.sealed != nil || c.digest != ([48]byte{}) {
					t.Fatal("tombstone payload")
				}
			}
		}
		if n != 1 {
			t.Fatal(n)
		}
	})
	t.Run("slides", func(t *testing.T) {
		data := slidePartsFixture(t)
		q := planRequest("sample-deck", "bento/slides")
		after := bytes.Replace(data, []byte("ALICE SAMPLE NOTES"), []byte("ALICE UPDATED NOTES"), 1)
		s, f := stageSetup(t, q, data, after)
		p, e := stageObjects(ctx, q, data, after, s, bindingFresh, bindingPermit, f)
		if e != nil {
			t.Fatal(e)
		}
		defer p.clear()
		if f.seals != 1 || f.opens != 1 || f.reuses != 9 {
			t.Fatal(f.seals, f.opens, f.reuses)
		}
		n := 0
		for _, c := range p.changes {
			n += len(c.sealed)
		}
		t.Logf("slides: %d sealed bytes from %d candidate bytes", n, f.plainBytes)
	})
}
func TestPublishedObjectStageReject(t *testing.T) {
	ctx := context.Background()
	data, id := textPartsFixture(t)
	q := planRequest(id, "bento/type")
	after := bytes.Replace(data, []byte("ALICE SYNTHETIC SECRET"), []byte("ALICE SYNTHETIC UPDATE"), 1)
	for _, mode := range []string{"seal", "open", "wrong plaintext", "wrong context", "tamper", "old ciphertext", "missing reuse", "tamper reuse"} {
		t.Run(mode, func(t *testing.T) {
			s, f := stageSetup(t, q, data, after)
			f.fail = mode
			if p, e := stageObjects(ctx, q, data, after, s, bindingFresh, bindingPermit, f); e == nil || p != nil {
				t.Fatal("accepted failure")
			}
		})
	}
	t.Run("second seal fails", func(t *testing.T) {
		q := q
		q.base = ""
		s, f := stageSetup(t, q, nil, data)
		f.fail = "second seal"
		if p, e := stageObjects(ctx, q, nil, data, s, bindingFresh, bindingPermit, f); e == nil || p != nil || f.seals != 2 || f.opens != 1 {
			t.Fatal("partial result", e)
		}
	})
	t.Run("revoked during seal", func(t *testing.T) {
		s, f := stageSetup(t, q, data, after)
		allow := true
		f.hook = func() { allow = false }
		if p, e := stageObjects(ctx, q, data, after, s, bindingFresh, func(context.Context, objectPlanRequest, objectIntent) bool { return allow }, f); e == nil || p != nil || f.opens != 0 {
			t.Fatal("revocation", e)
		}
	})
	t.Run("freshness lost during seal", func(t *testing.T) {
		s, f := stageSetup(t, q, data, after)
		fresh := true
		f.hook = func() { fresh = false }
		if p, e := stageObjects(ctx, q, data, after, s, func(context.Context, objectPlanRequest) bool { return fresh }, bindingPermit, f); e == nil || p != nil || f.opens != 0 {
			t.Fatal("freshness", e)
		}
	})
	t.Run("cancelled during seal", func(t *testing.T) {
		s, f := stageSetup(t, q, data, after)
		ctx, cancel := context.WithCancel(ctx)
		defer cancel()
		f.hook = cancel
		if p, e := stageObjects(ctx, q, data, after, s, bindingFresh, bindingPermit, f); e == nil || p != nil || f.opens != 0 {
			t.Fatal("cancel", e)
		}
	})
	t.Run("no provider", func(t *testing.T) {
		s, _ := stageSetup(t, q, data, after)
		if p, e := stageObjects(ctx, q, data, after, s, bindingFresh, bindingPermit, nil); e == nil || p != nil {
			t.Fatal("nil provider accepted")
		}
	})
	t.Run("denied reuse before provider", func(t *testing.T) {
		s, f := stageSetup(t, q, data, after)
		if p, e := stageObjects(ctx, q, data, after, s, bindingFresh, func(_ context.Context, _ objectPlanRequest, i objectIntent) bool { return i.action != "reuse" }, f); e == nil || p != nil || f.seals != 0 || f.reuses != 0 {
			t.Fatal("provider called", e)
		}
	})
}
