//go:build linux

package opentdfbridge

import (
	"context"
	"crypto/sha512"
)

// Private handoff from the verified Bento source collector to a future Forge
// packager. This is not a wire format, canonical revision, signed checkpoint,
// authorization proof or production import path. Source IDs and SHA-384
// ciphertext digests must never be substituted for canonical Forge revision IDs.
// The caller must retain this plan in trusted host memory. In particular, never
// construct a plan from a received bundle and use it as its own trust root.
type portableClosureRef struct {
	id, parent, operation string
	digest                [48]byte
	size                  int
}
type portableClosure struct {
	workspace, head, genesis, genesisOperation, documentID, format string
	refs                                                           []portableClosureRef
}
type portablePayload struct {
	digest [48]byte
	bytes  []byte
}

// Copy only metadata from an authenticated collector result. Verify closure
// against the registry-bound selection and exact bytes, not a mutable source
// map. No second copy of potentially large ciphertext is retained in the plan.
func freezePortableClosure(ctx context.Context, source portableSource) (*portableClosure, error) {
	if e := ctx.Err(); e != nil {
		return nil, e
	}
	if !revisionID(source.Workspace) || !revisionID(source.Head) || !revisionID(source.Genesis) || !revisionID(source.GenesisOperation) || source.DocumentID == "" || len(source.DocumentID) > 512 || (source.Format != "bento/type" && source.Format != "bento/slides") || len(source.Revisions) == 0 || len(source.Revisions) > portableSourceRevisions {
		return nil, errRevision
	}
	if source.Revisions[0].ID != source.Genesis || source.Revisions[0].Operation != source.GenesisOperation {
		return nil, errRevision
	}
	plan := &portableClosure{workspace: source.Workspace, head: source.Head, genesis: source.Genesis, genesisOperation: source.GenesisOperation, documentID: source.DocumentID, format: source.Format, refs: make([]portableClosureRef, 0, len(source.Revisions))}
	ids, ops := map[string]bool{}, map[string]bool{}
	digests := map[[48]byte]bool{}
	parent := ""
	remaining := portableSourceLimit
	for _, r := range source.Revisions {
		if e := ctx.Err(); e != nil {
			return nil, e
		}
		n := len(r.Ciphertext)
		if !revisionID(r.ID) || !revisionID(r.Operation) || r.Parent != parent || ids[r.ID] || ops[r.Operation] || digests[r.Digest] || n == 0 || n > remaining || sha512.Sum384(r.Ciphertext) != r.Digest {
			return nil, errRevision
		}
		ids[r.ID] = true
		ops[r.Operation] = true
		digests[r.Digest] = true
		plan.refs = append(plan.refs, portableClosureRef{r.ID, r.Parent, r.Operation, r.Digest, n})
		parent = r.ID
		remaining -= n
	}
	if parent != plan.head {
		return nil, errRevision
	}
	if e := ctx.Err(); e != nil {
		return nil, e
	}
	return plan, nil
}

// Check a candidate payload set against the previously retained trusted plan.
// Transport order is irrelevant. Unknown, missing, duplicate, shortened, or
// changed payloads fail. Never accept a self-declared digest in lieu of the
// expected reference. Caller owns the bytes and must not mutate them between
// verification and use; future streaming packaging must verify the bytes
// actually written. This method does not reauthorize a later publication.
func (p *portableClosure) verifyPayloads(ctx context.Context, payloads []portablePayload) error {
	if e := ctx.Err(); e != nil {
		return e
	}
	if p == nil || len(p.refs) == 0 || len(p.refs) > portableSourceRevisions || len(payloads) != len(p.refs) {
		return errRevision
	}
	expected := make(map[[48]byte]int, len(p.refs))
	remaining := portableSourceLimit
	for _, r := range p.refs {
		if _, exists := expected[r.digest]; exists || r.size <= 0 || r.size > remaining {
			return errRevision
		}
		expected[r.digest] = r.size
		remaining -= r.size
	}
	for _, b := range payloads {
		if e := ctx.Err(); e != nil {
			return e
		}
		n, ok := expected[b.digest]
		if !ok || len(b.bytes) != n || sha512.Sum384(b.bytes) != b.digest {
			return errRevision
		}
		delete(expected, b.digest)
	}
	if len(expected) != 0 {
		return errRevision
	}
	return ctx.Err()
}
