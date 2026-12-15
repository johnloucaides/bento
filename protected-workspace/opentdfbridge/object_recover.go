//go:build linux

package opentdfbridge

import (
	"bytes"
	"context"
	"crypto/sha512"
	"os"
)

// Local exact-current confirmation, not a history receipt or a recovery
// writer. The caller supplies an independently authenticated CURRENT pin,
// original predecessor and exact request/record. A retained archive alone
// proves neither publication nor current status. No automatic finalization.
// status must check live status/read authorization, not historical write
// authority; the provider must serialize disclosure if required. This local
// sampled check does not establish external freshness or rollback resistance.
type objectStatusPermit func(context.Context, objectPlanRequest, [48]byte) bool

func (s objectHeadStore) confirmCurrent(ctx context.Context, blobs objectBlobStore, selected objectSelection, cut *pendingObjectSet, predecessor, current [48]byte, record []byte, verify objectRecordVerifier, status objectStatusPermit) ([48]byte, error) {
	var zero [48]byte
	if e := ctx.Err(); e != nil {
		return zero, e
	}
	if verify == nil || status == nil || cut == nil || cut.request != selected.request || s.workspace != selected.request.workspace || blobs.workspace != s.workspace || !blobs.valid() || !(objectBlobStore{s.dir, s.workspace}).valid() || len(record) == 0 || len(record) > indexLimit || current == zero || current == predecessor || (predecessor == zero) != (cut.request.base == "") {
		return zero, errRevision
	}
	record = bytes.Clone(record)
	defer clear(record)
	if sha512.Sum384(record) != current || !status(ctx, cut.request, current) {
		return zero, errPermission
	}
	a, e := os.Stat(s.dir)
	if e != nil {
		return zero, e
	}
	b, e := os.Stat(blobs.dir)
	if e != nil || os.SameFile(a, b) {
		return zero, errRevision
	}
	lock := revisionStore{dir: s.dir}
	unlock, e := lock.lock(ctx)
	if e != nil {
		return zero, e
	}
	defer unlock()
	if ctx.Err() != nil || !status(ctx, cut.request, current) {
		return zero, errPermission
	}
	head, e := s.read()
	defer clear(head)
	if e != nil || !bytes.Equal(head, record) {
		return zero, errConflict
	}
	records := objectBlobStore{s.dir, s.workspace}
	archived, e := records.read(ctx, current)
	defer clear(archived)
	if e != nil || !bytes.Equal(archived, record) {
		return zero, errRevision
	}
	if predecessor != zero {
		old, e := records.read(ctx, predecessor)
		clear(old)
		if e != nil {
			return zero, e
		}
	}
	if e = verifyObjectRefs(ctx, blobs, selected, cut); e != nil {
		return zero, e
	}
	if e = verify(ctx, predecessor, record, selected, cut); e != nil {
		return zero, e
	}
	if sha512.Sum384(record) != current {
		return zero, errRevision
	}
	// Resolve a possible lost directory-sync response. No record/head write.
	if e = syncDirectory(s.dir); e != nil {
		return zero, e
	}
	if ctx.Err() != nil || !status(ctx, cut.request, current) {
		return zero, errPermission
	}
	return current, nil
}
