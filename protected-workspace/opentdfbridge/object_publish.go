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

// Local publication of opaque protected records only. A dedicated, trusted
// directory is provisioned by the broker for one workspace. No canonical
// manifest format, signature provider, rollback-resistant anchor or API.
type objectHeadStore struct{ dir, workspace string }

// The verifier must independently authenticate the opaque candidate, bind
// its exact predecessor, selected request, complete cut and authority evidence.
// The gate must authorize the exact record and serialize live authority with
// commit, invoke commit synchronously at most once, and never retain it.
// A sampled callback alone cannot implement that provider guarantee.
type objectRecordVerifier func(context.Context, [48]byte, []byte, objectSelection, *pendingObjectSet) error
type objectPublicationGate func(context.Context, [48]byte, [48]byte, *pendingObjectSet, func() error) error

func (s objectHeadStore) read() ([]byte, error) {
	if !revisionID(s.workspace) || !filepath.IsAbs(s.dir) || !privateDirectory(s.dir) {
		return nil, errRevision
	}
	b, e := readBounded(filepath.Join(s.dir, "head.record"), indexLimit)
	if errors.Is(e, os.ErrNotExist) {
		return nil, nil
	}
	if e != nil || len(b) == 0 {
		return nil, errRevision
	}
	return b, nil
}

// expected is independently authenticated, never learned from an untrusted
// head file. Zero denotes explicitly authorized genesis. All inputs except
// the owned copy of record must remain immutable during the call. The cut
// is trusted internal state produced by persistObjectRefs, not guest data.
// An error after rename is an uncertain outcome: do not automatically retry
// as a new operation. Recovery/idempotency and an external anchor are pending.
func (s objectHeadStore) comparePublish(ctx context.Context, blobs objectBlobStore, selected objectSelection, cut *pendingObjectSet, expected [48]byte, record []byte, verify objectRecordVerifier, gate objectPublicationGate) ([48]byte, error) {
	var zero [48]byte
	if e := ctx.Err(); e != nil {
		return zero, e
	}
	if verify == nil || gate == nil || cut == nil || s.workspace != selected.request.workspace || blobs.workspace != s.workspace || cut.request != selected.request || !revisionID(s.workspace) || !filepath.IsAbs(s.dir) || !privateDirectory(s.dir) || !blobs.valid() || len(record) == 0 || len(record) > indexLimit || (expected == zero) != (cut.request.base == "") {
		return zero, errRevision
	}
	a, e := os.Stat(s.dir)
	if e != nil {
		return zero, e
	}
	b, e := os.Stat(blobs.dir)
	if e != nil || os.SameFile(a, b) {
		return zero, errRevision
	}
	record = bytes.Clone(record)
	defer clear(record)
	digest := sha512.Sum384(record)
	if digest == expected || digest == zero {
		return zero, errConflict
	}
	lock := revisionStore{dir: s.dir}
	unlock, e := lock.lock(ctx)
	if e != nil {
		return zero, e
	}
	defer unlock()
	prior, e := s.read()
	if e != nil {
		return zero, e
	}
	defer clear(prior)
	if (prior == nil && expected != zero) || (prior != nil && sha512.Sum384(prior) != expected) {
		return zero, errConflict
	}
	// Opaque authenticated records are retained separately from object blobs.
	records := objectBlobStore{s.dir, s.workspace}
	if prior != nil {
		archived, err := records.read(ctx, expected)
		valid := err == nil && bytes.Equal(archived, prior)
		clear(archived)
		if !valid {
			return zero, errRevision
		}
	}
	if e = verifyObjectRefs(ctx, blobs, selected, cut); e != nil {
		return zero, e
	}
	if e = verify(ctx, expected, record, selected, cut); e != nil {
		return zero, e
	}
	if sha512.Sum384(record) != digest {
		return zero, errRevision
	}
	called := false
	var commitErr error
	e = gate(ctx, expected, digest, cut, func() error {
		if called {
			return errConflict
		}
		called = true
		commitErr = func() error {
			if e := ctx.Err(); e != nil {
				return e
			}
			if e := verifyObjectRefs(ctx, blobs, selected, cut); e != nil {
				return e
			}
			if sha512.Sum384(record) != digest {
				return errRevision
			}
			if e := ctx.Err(); e != nil {
				return e
			}
			// Durable immutable record first, then the sole local commit point.
			// Failure can leave an unreachable record; recovery is separate.
			if _, e := records.put(ctx, digest, record); e != nil {
				return e
			}
			if e := ctx.Err(); e != nil {
				return e
			}
			if e := publish(s.dir, "head.record", record); e != nil {
				return e
			}
			got, e := s.read()
			defer clear(got)
			if e != nil || !bytes.Equal(got, record) {
				return errRevision
			}
			return nil
		}()
		return commitErr
	})
	if e != nil {
		return zero, e
	}
	if !called {
		return zero, errPermission
	}
	if commitErr != nil {
		return zero, commitErr
	}
	return digest, nil
}
