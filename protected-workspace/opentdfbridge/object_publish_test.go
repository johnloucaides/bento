//go:build linux

package opentdfbridge

import (
	"bytes"
	"context"
	"crypto/sha512"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"sync"
	"testing"
)

type publicationFixture struct {
	head          objectHeadStore
	blobs         objectBlobStore
	selected      objectSelection
	cut           *pendingObjectSet
	prior, record []byte
	expected      [48]byte
}

func publicationSetup(t *testing.T, genesis bool) publicationFixture {
	t.Helper()
	ctx := context.Background()
	data := slidePartsFixture(t)
	q := planRequest("sample-deck", "bento/slides")
	before, after := data, bytes.Replace(data, []byte("ALICE SAMPLE NOTES"), []byte("ALICE UPDATED NOTES"), 1)
	if genesis {
		q.base = ""
		before = nil
	}
	s, f, blobs := refSetup(t, q, before, after)
	cut, e := persistObjectRefs(ctx, blobs, q, before, after, s, bindingFresh, bindingPermit, f)
	if e != nil {
		t.Fatal(e)
	}
	dir := filepath.Join(t.TempDir(), "heads")
	if e = os.Mkdir(dir, 0700); e != nil {
		t.Fatal(e)
	}
	x := publicationFixture{head: objectHeadStore{dir, q.workspace}, blobs: blobs, selected: s, cut: cut, record: []byte("opaque test successor record")}
	if !genesis {
		x.prior = []byte("opaque test predecessor record")
		x.expected = sha512.Sum384(x.prior)
		if _, e = (objectBlobStore{dir, q.workspace}).put(ctx, x.expected, x.prior); e != nil {
			t.Fatal(e)
		}
		if e = publish(dir, "head.record", x.prior); e != nil {
			t.Fatal(e)
		}
	}
	return x
}

// Exact host fixture equality stands for independent authentication. Neither
// these opaque byte strings nor this verifier are real protected manifests.
func (f publicationFixture) verifier() objectRecordVerifier {
	want := *f.cut
	want.refs = append([]persistentObjectRef(nil), want.refs...)
	return func(_ context.Context, expected [48]byte, record []byte, s objectSelection, cut *pendingObjectSet) error {
		if expected != f.expected || !bytes.Equal(record, f.record) || !reflect.DeepEqual(s, f.selected) || !reflect.DeepEqual(*cut, want) {
			return errPermission
		}
		return nil
	}
}
func publicationAllow(_ context.Context, _, _ [48]byte, _ *pendingObjectSet, commit func() error) error {
	return commit()
}
func (f publicationFixture) publish(ctx context.Context, verify objectRecordVerifier, gate objectPublicationGate) ([48]byte, error) {
	return f.head.comparePublish(ctx, f.blobs, f.selected, f.cut, f.expected, f.record, verify, gate)
}
func (f publicationFixture) requireHead(t *testing.T, want []byte) {
	t.Helper()
	got, e := (objectHeadStore{f.head.dir, f.head.workspace}).read()
	if e != nil || !bytes.Equal(got, want) {
		t.Fatal("unexpected head", e)
	}
}
func TestPublishedObjectHeadCommit(t *testing.T) {
	for _, genesis := range []bool{true, false} {
		name := "update"
		if genesis {
			name = "genesis"
		}
		t.Run(name, func(t *testing.T) {
			f := publicationSetup(t, genesis)
			d, e := f.publish(context.Background(), f.verifier(), publicationAllow)
			if e != nil || d != sha512.Sum384(f.record) {
				t.Fatal(e)
			}
			f.requireHead(t, f.record)
			records := objectBlobStore{f.head.dir, f.head.workspace}
			got, e := records.read(context.Background(), d)
			if e != nil || !bytes.Equal(got, f.record) {
				t.Fatal("missing successor record", e)
			}
			if !genesis {
				got, e = records.read(context.Background(), f.expected)
				if e != nil || !bytes.Equal(got, f.prior) {
					t.Fatal("missing predecessor record", e)
				}
			}
			// Stale predecessor cannot publish even the same record again.
			if _, e = f.publish(context.Background(), f.verifier(), publicationAllow); !errors.Is(e, errConflict) {
				t.Fatal("stale retry", e)
			}
			f.requireHead(t, f.record)
		})
	}
}
func TestPublishedObjectHeadDenials(t *testing.T) {
	ctx := context.Background()
	for _, mode := range []string{"missing verifier", "missing gate", "gate denied", "gate omitted commit", "wrong pin", "wrong candidate", "wrong cut", "missing new blob", "missing prior blob", "wrong workspace", "same directory", "missing head", "missing archived predecessor", "corrupt archived successor", "cancelled", "cancelled in gate", "blob lost in gate"} {
		t.Run(mode, func(t *testing.T) {
			f := publicationSetup(t, false)
			verify, gate := f.verifier(), objectPublicationGate(publicationAllow)
			want := f.prior
			callCtx, cancel := context.WithCancel(ctx)
			defer cancel()
			switch mode {
			case "missing verifier":
				verify = nil
			case "missing gate":
				gate = nil
			case "gate denied":
				gate = func(context.Context, [48]byte, [48]byte, *pendingObjectSet, func() error) error { return errPermission }
			case "gate omitted commit":
				gate = func(context.Context, [48]byte, [48]byte, *pendingObjectSet, func() error) error { return nil }
			case "wrong pin":
				f.expected[0] ^= 1
			case "wrong candidate":
				f.record = []byte("different record")
			case "wrong cut":
				f.cut.refs = f.cut.refs[1:]
			case "missing new blob":
				for _, r := range f.cut.refs {
					if r.intent.action == "update" {
						if e := os.Remove(f.blobs.path(r.digest)); e != nil {
							t.Fatal(e)
						}
						break
					}
				}
			case "missing prior blob":
				if e := os.Remove(f.blobs.path(f.cut.refs[0].intent.prior.ciphertext)); e != nil {
					t.Fatal(e)
				}
			case "wrong workspace":
				f.blobs.workspace = "other"
			case "same directory":
				f.blobs.dir = f.head.dir
			case "missing head":
				if e := os.Remove(filepath.Join(f.head.dir, "head.record")); e != nil {
					t.Fatal(e)
				}
				want = nil
			case "missing archived predecessor":
				if e := os.Remove((objectBlobStore{f.head.dir, f.head.workspace}).path(f.expected)); e != nil {
					t.Fatal(e)
				}
			case "corrupt archived successor":
				if e := os.WriteFile((objectBlobStore{f.head.dir, f.head.workspace}).path(sha512.Sum384(f.record)), []byte("corrupt"), 0400); e != nil {
					t.Fatal(e)
				}
			case "cancelled":
				cancel()
			case "cancelled in gate":
				gate = func(_ context.Context, _, _ [48]byte, _ *pendingObjectSet, commit func() error) error {
					cancel()
					return commit()
				}
			case "blob lost in gate":
				gate = func(_ context.Context, _, _ [48]byte, _ *pendingObjectSet, commit func() error) error {
					if e := os.Remove(f.blobs.path(f.cut.refs[0].intent.prior.ciphertext)); e != nil {
						t.Fatal(e)
					}
					return commit()
				}
			}
			if d, e := f.publish(callCtx, verify, gate); e == nil || d != ([48]byte{}) {
				t.Fatal("invalid publication accepted", e)
			}
			f.requireHead(t, want)
		})
	}
}
func TestPublishedObjectHeadConcurrent(t *testing.T) {
	f := publicationSetup(t, false)
	g := f
	g.record = []byte("other opaque successor")
	// Both fixture records have the same predecessor and valid references.
	// Local lock must serialize separate callers; exactly one may advance.
	type result struct {
		digest [48]byte
		err    error
	}
	results := make(chan result, 2)
	start := make(chan struct{})
	var wg sync.WaitGroup
	for _, x := range []publicationFixture{f, g} {
		wg.Add(1)
		go func(x publicationFixture) {
			defer wg.Done()
			<-start
			d, e := x.publish(context.Background(), x.verifier(), publicationAllow)
			results <- result{d, e}
		}(x)
	}
	close(start)
	wg.Wait()
	close(results)
	var winner [48]byte
	n, conflicts := 0, 0
	for r := range results {
		if r.err == nil {
			n++
			winner = r.digest
		} else if errors.Is(r.err, errConflict) {
			conflicts++
		} else {
			t.Fatal(r.err)
		}
	}
	got, e := f.head.read()
	if e != nil || n != 1 || conflicts != 1 || sha512.Sum384(got) != winner {
		t.Fatal(n, conflicts, e)
	}
}
func TestPublishedObjectHeadUncertainOutcome(t *testing.T) {
	f := publicationSetup(t, false)
	// A lost response after successful commit is not proof of failure.
	gate := func(_ context.Context, _, _ [48]byte, _ *pendingObjectSet, commit func() error) error {
		if e := commit(); e != nil {
			return e
		}
		return errPermission
	}
	if d, e := f.publish(context.Background(), f.verifier(), gate); e == nil || d != ([48]byte{}) {
		t.Fatal("unexpected success", e)
	}
	f.requireHead(t, f.record)
	if _, e := f.publish(context.Background(), f.verifier(), publicationAllow); !errors.Is(e, errConflict) {
		t.Fatal("stale retry", e)
	}
}
