//go:build linux

package opentdfbridge

import (
	"bytes"
	"context"
	"crypto/sha512"
	"errors"
	"os"
	"path/filepath"
)

// Local opaque operation reservation, not an authority log or canonical
// Forge record. The independent provider supplies and authenticates the
// ticket, including actor, exact request, predecessor and successor.
// Use a dedicated trusted private directory per workspace.
type objectOperationStore struct{ dir, workspace string }
type objectOperationIntent struct {
	request                        objectPlanRequest
	predecessor, successor, ticket [48]byte
}
type objectTicketVerifier func(context.Context, objectOperationIntent, []byte) error

func (s objectOperationStore) valid(i objectOperationIntent) bool {
	zero := [48]byte{}
	return filepath.IsAbs(s.dir) && privateDirectory(s.dir) && revisionID(s.workspace) && i.request.workspace == s.workspace && revisionID(i.request.operation) && textID.MatchString(i.request.document) && (i.request.format == "bento/type" || i.request.format == "bento/slides") && (i.request.base == "" || revisionID(i.request.base)) && (i.predecessor == zero) == (i.request.base == "") && i.successor != zero && i.successor != i.predecessor && i.ticket != zero
}
func (s objectOperationStore) path(i objectOperationIntent) string {
	return filepath.Join(s.dir, i.request.operation+".ticket")
}

// Reserve exact opaque bytes once. An existing operation cannot be rebound,
// even to another otherwise valid ticket. Reservation is NOT publication.
// Call only with current prepare authorization in the trusted provider.
func (s objectOperationStore) reserve(ctx context.Context, i objectOperationIntent, ticket []byte, verify objectTicketVerifier) error {
	if e := ctx.Err(); e != nil {
		return e
	}
	if !s.valid(i) || verify == nil || len(ticket) == 0 || len(ticket) > indexLimit {
		return errRevision
	}
	ticket = bytes.Clone(ticket)
	defer clear(ticket)
	if sha512.Sum384(ticket) != i.ticket {
		return errRevision
	}
	if e := verify(ctx, i, ticket); e != nil {
		return e
	}
	if sha512.Sum384(ticket) != i.ticket {
		return errRevision
	}
	lock := revisionStore{dir: s.dir}
	unlock, e := lock.lock(ctx)
	if e != nil {
		return e
	}
	defer unlock()
	if e = ctx.Err(); e != nil {
		return e
	}
	if e = verify(ctx, i, ticket); e != nil {
		return e
	}
	if sha512.Sum384(ticket) != i.ticket {
		return errRevision
	}
	if e = ctx.Err(); e != nil {
		return e
	}
	old, e := readBounded(s.path(i), indexLimit)
	if e == nil {
		defer clear(old)
		if !bytes.Equal(old, ticket) {
			return errConflict
		}
		return syncDirectory(s.dir)
	}
	if !errors.Is(e, os.ErrNotExist) {
		return errRevision
	}
	f, e := os.CreateTemp(s.dir, ".ticket-")
	if e != nil {
		return e
	}
	name := f.Name()
	defer os.Remove(name)
	defer f.Close()
	if n, e := f.Write(ticket); e != nil || n != len(ticket) {
		return errRevision
	}
	if e = f.Sync(); e != nil {
		return e
	}
	if e = f.Close(); e != nil {
		return e
	}
	if e = ctx.Err(); e != nil {
		return e
	}
	if e = os.Link(name, s.path(i)); e != nil {
		return e
	}
	if e = os.Remove(name); e != nil {
		return e
	}
	if e = syncDirectory(s.dir); e != nil {
		return e
	}
	got, e := readBounded(s.path(i), indexLimit)
	defer clear(got)
	if e != nil || !bytes.Equal(got, ticket) {
		return errRevision
	}
	return ctx.Err()
}

// A trusted, independently authenticated, fresh view of the shared Forge
// anchor. Pending is the exact successor being recovered, Ticket its exact
// reservation pin. For stable successor confirmation Ticket must bind that
// operation. No local file can establish anchor freshness.
type objectAnchorView struct{ current, pending, ticket [48]byte }
type objectAnchorReader func(context.Context, objectOperationIntent) (objectAnchorView, error)
type objectRecoveryState string

const (
	recoveryBlocked           objectRecoveryState = "pending-predecessor-blocked"
	recoveryFinalizeCandidate objectRecoveryState = "pending-successor-needs-anchor-finalization"
	recoveryCommitted         objectRecoveryState = "exact-current-committed"
	recoveryUnpublished       objectRecoveryState = "no-current-publication-evidence"
)

// Inspect an exact reserved operation after restart. Never writes the head,
// advances the anchor, replays an operation or returns historical authority as
// live permission. The shared provider must independently finalize any pending
// successor and serialize revocation/disclosure. Older completed operations
// after head advancement are deliberately not supported by this local helper.
func (s objectOperationStore) inspect(ctx context.Context, heads objectHeadStore, blobs objectBlobStore, i objectOperationIntent, selected objectSelection, cut *pendingObjectSet, record []byte, ticketVerify objectTicketVerifier, recordVerify objectRecordVerifier, anchor objectAnchorReader, status objectStatusPermit) (objectRecoveryState, error) {
	fail := func() (objectRecoveryState, error) { return "", errRevision }
	if e := ctx.Err(); e != nil {
		return "", e
	}
	if !s.valid(i) || heads.workspace != s.workspace || blobs.workspace != s.workspace || !blobs.valid() || !(objectBlobStore{heads.dir, heads.workspace}).valid() || cut == nil || cut.request != i.request || selected.request != i.request || ticketVerify == nil || recordVerify == nil || anchor == nil || status == nil || len(record) == 0 || len(record) > indexLimit {
		return fail()
	}
	a, e := os.Stat(s.dir)
	if e != nil {
		return "", e
	}
	b, e := os.Stat(heads.dir)
	if e != nil {
		return "", e
	}
	c, e := os.Stat(blobs.dir)
	if e != nil || os.SameFile(a, b) || os.SameFile(a, c) || os.SameFile(b, c) {
		return fail()
	}
	record = bytes.Clone(record)
	defer clear(record)
	if sha512.Sum384(record) != i.successor || !status(ctx, i.request, i.successor) {
		return "", errPermission
	}
	lock := revisionStore{dir: heads.dir}
	unlock, e := lock.lock(ctx)
	if e != nil {
		return "", e
	}
	defer unlock()
	ticket, e := readBounded(s.path(i), indexLimit)
	defer clear(ticket)
	if e != nil || sha512.Sum384(ticket) != i.ticket {
		return fail()
	}
	if e = ticketVerify(ctx, i, ticket); e != nil {
		return "", e
	}
	if sha512.Sum384(ticket) != i.ticket {
		return fail()
	}
	view, e := anchor(ctx, i)
	if e != nil {
		return "", e
	}
	head, e := heads.read()
	defer clear(head)
	if e != nil {
		return "", e
	}
	zero := [48]byte{}
	local := zero
	if head != nil {
		local = sha512.Sum384(head)
	}
	archive := objectBlobStore{heads.dir, heads.workspace}
	if i.predecessor != zero {
		old, e := archive.read(ctx, i.predecessor)
		clear(old)
		if e != nil {
			return fail()
		}
	}
	var state objectRecoveryState
	switch {
	case view.current == i.predecessor && view.pending == i.successor && view.ticket == i.ticket && local == i.predecessor:
		state = recoveryBlocked
	case view.current == i.predecessor && view.pending == i.successor && view.ticket == i.ticket && local == i.successor:
		state = recoveryFinalizeCandidate
	case view.current == i.successor && view.pending == zero && view.ticket == i.ticket && local == i.successor:
		state = recoveryCommitted
	case view.current == i.predecessor && view.pending == zero && local == i.predecessor:
		state = recoveryUnpublished
	default:
		return "", errConflict
	}
	if local == i.successor {
		stored, e := archive.read(ctx, i.successor)
		defer clear(stored)
		if e != nil || !bytes.Equal(stored, record) || !bytes.Equal(head, record) {
			return fail()
		}
	}
	if e = verifyObjectRefs(ctx, blobs, selected, cut); e != nil {
		return "", e
	}
	if e = recordVerify(ctx, i.predecessor, record, selected, cut); e != nil {
		return "", e
	}
	if sha512.Sum384(record) != i.successor {
		return fail()
	}
	again, e := anchor(ctx, i)
	if e != nil {
		return "", e
	}
	if again != view {
		return "", errConflict
	}
	if ctx.Err() != nil || !status(ctx, i.request, i.successor) {
		return "", errPermission
	}
	return state, nil
}
