//go:build linux

package opentdfbridge

import (
	"context"
	"crypto/sha512"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"testing"
)

func operationFixture(t *testing.T, f publicationFixture) (objectOperationStore, objectOperationIntent, []byte, objectTicketVerifier) {
	t.Helper()
	dir := filepath.Join(t.TempDir(), "operations")
	if e := os.Mkdir(dir, 0700); e != nil {
		t.Fatal(e)
	}
	ticket := []byte("opaque protected operation ticket")
	i := objectOperationIntent{f.cut.request, f.expected, sha512.Sum384(f.record), sha512.Sum384(ticket)}
	s := objectOperationStore{dir, f.head.workspace}
	verify := func(_ context.Context, x objectOperationIntent, b []byte) error {
		if x != i || sha512.Sum384(b) != i.ticket {
			return errPermission
		}
		return nil
	}
	return s, i, ticket, verify
}
func TestPublishedObjectOperationReserve(t *testing.T) {
	ctx := context.Background()
	f := publicationSetup(t, false)
	s, i, ticket, v := operationFixture(t, f)
	if e := s.reserve(ctx, i, ticket, v); e != nil {
		t.Fatal(e)
	}
	old, e := os.Stat(s.path(i))
	if e != nil {
		t.Fatal(e)
	}
	if e = (objectOperationStore{s.dir, s.workspace}).reserve(ctx, i, ticket, v); e != nil {
		t.Fatal(e)
	}
	now, e := os.Stat(s.path(i))
	if e != nil || !os.SameFile(old, now) {
		t.Fatal("retry replaced ticket", e)
	}
	other := []byte("another valid protected ticket")
	x := i
	x.ticket = sha512.Sum384(other)
	if e = s.reserve(ctx, x, other, func(context.Context, objectOperationIntent, []byte) error { return nil }); !errors.Is(e, errConflict) {
		t.Fatal("rebound operation", e)
	}
	f.requireHead(t, f.prior)
}
func TestPublishedObjectOperationConcurrent(t *testing.T) {
	ctx := context.Background()
	f := publicationSetup(t, false)
	s, i, ticket, _ := operationFixture(t, f)
	other := []byte("another valid ticket")
	x := i
	x.ticket = sha512.Sum384(other)
	var wg sync.WaitGroup
	results := make(chan error, 2)
	for _, a := range []struct {
		i objectOperationIntent
		b []byte
	}{{i, ticket}, {x, other}} {
		wg.Add(1)
		go func(a struct {
			i objectOperationIntent
			b []byte
		}) {
			defer wg.Done()
			results <- s.reserve(ctx, a.i, a.b, func(context.Context, objectOperationIntent, []byte) error { return nil })
		}(a)
	}
	wg.Wait()
	close(results)
	n, c := 0, 0
	for e := range results {
		if e == nil {
			n++
		} else if errors.Is(e, errConflict) {
			c++
		} else {
			t.Fatal(e)
		}
	}
	if n != 1 || c != 1 {
		t.Fatal(n, c)
	}
}
func TestPublishedObjectOperationRecovery(t *testing.T) {
	ctx := context.Background()
	zero := [48]byte{}
	for _, tc := range []struct {
		name            string
		commit, archive bool
		view            string
		want            objectRecoveryState
	}{
		{"old pending blocked", false, false, "pending", recoveryBlocked},
		{"archive only blocked", false, true, "pending", recoveryBlocked},
		{"new pending needs finalize", true, false, "pending", recoveryFinalizeCandidate},
		{"new stable committed", true, false, "successor", recoveryCommitted},
		{"no evidence", false, false, "predecessor", recoveryUnpublished},
		{"stable old local new", true, false, "predecessor", ""},
		{"stable new local old", false, false, "successor", ""},
		{"wrong pending ticket", true, false, "wrong ticket", ""},
		{"foreign pending", false, false, "foreign", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := publicationSetup(t, false)
			s, i, ticket, v := operationFixture(t, f)
			if e := s.reserve(ctx, i, ticket, v); e != nil {
				t.Fatal(e)
			}
			if tc.commit {
				if _, e := f.publish(ctx, f.verifier(), publicationAllow); e != nil {
					t.Fatal(e)
				}
			}
			if tc.archive {
				if _, e := (objectBlobStore{f.head.dir, f.head.workspace}).put(ctx, i.successor, f.record); e != nil {
					t.Fatal(e)
				}
			}
			view := objectAnchorView{i.predecessor, i.successor, i.ticket}
			switch tc.view {
			case "successor":
				view = objectAnchorView{i.successor, zero, i.ticket}
			case "predecessor":
				view = objectAnchorView{i.predecessor, zero, zero}
			case "wrong ticket":
				view.ticket[0] ^= 1
			case "foreign":
				view.pending[0] ^= 1
			}
			read := func(context.Context, objectOperationIntent) (objectAnchorView, error) { return view, nil }
			got, e := s.inspect(ctx, f.head, f.blobs, i, f.selected, f.cut, f.record, v, f.verifier(), read, func(context.Context, objectPlanRequest, [48]byte) bool { return true })
			if got != tc.want || (e == nil) != (tc.want != "") {
				t.Fatal(got, e, tc.want)
			}
			if tc.commit {
				f.requireHead(t, f.record)
			} else {
				f.requireHead(t, f.prior)
			}
		})
	}
}
func TestPublishedObjectOperationReject(t *testing.T) {
	ctx := context.Background()
	for _, mode := range []string{"missing ticket", "corrupt ticket", "ticket verifier denied", "historical verifier denied", "missing dependency", "anchor changed", "status revoked", "cancelled", "wrong operation", "wrong record", "missing archive"} {
		t.Run(mode, func(t *testing.T) {
			f := publicationSetup(t, false)
			s, i, ticket, v := operationFixture(t, f)
			if e := s.reserve(ctx, i, ticket, v); e != nil {
				t.Fatal(e)
			}
			if _, e := f.publish(ctx, f.verifier(), publicationAllow); e != nil {
				t.Fatal(e)
			}
			view := objectAnchorView{i.successor, [48]byte{}, i.ticket}
			reads, checks := 0, 0
			read := func(context.Context, objectOperationIntent) (objectAnchorView, error) {
				reads++
				x := view
				if mode == "anchor changed" && reads > 1 {
					x.current[0] ^= 1
				}
				return x, nil
			}
			status := func(context.Context, objectPlanRequest, [48]byte) bool {
				checks++
				return mode != "status revoked" || checks == 1
			}
			rv := f.verifier()
			record := f.record
			call, cancel := context.WithCancel(ctx)
			defer cancel()
			switch mode {
			case "missing ticket":
				if e := os.Remove(s.path(i)); e != nil {
					t.Fatal(e)
				}
			case "corrupt ticket":
				if e := os.WriteFile(s.path(i), []byte("bad"), 0600); e != nil {
					t.Fatal(e)
				}
			case "ticket verifier denied":
				v = func(context.Context, objectOperationIntent, []byte) error { return errPermission }
			case "historical verifier denied":
				rv = func(context.Context, [48]byte, []byte, objectSelection, *pendingObjectSet) error {
					return errPermission
				}
			case "missing dependency":
				if e := os.Remove(f.blobs.path(f.cut.refs[0].digest)); e != nil {
					t.Fatal(e)
				}
			case "cancelled":
				cancel()
			case "wrong operation":
				i.request.operation = "wrong"
			case "wrong record":
				record = []byte("bad")
			case "missing archive":
				if e := os.Remove((objectBlobStore{f.head.dir, f.head.workspace}).path(i.successor)); e != nil {
					t.Fatal(e)
				}
			}
			if got, e := s.inspect(call, f.head, f.blobs, i, f.selected, f.cut, record, v, rv, read, status); e == nil || got != "" {
				t.Fatal("accepted", got, e)
			}
			f.requireHead(t, f.record)
		})
	}
}
