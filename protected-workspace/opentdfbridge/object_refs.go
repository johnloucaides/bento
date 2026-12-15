//go:build linux

package opentdfbridge

import "context"

// A private, in-memory cut of durable ciphertext references, not a published
// manifest, canonical revision identity, or independently authenticated anchor.
// The next transaction layer must authenticate it and bind it to the exact
// selected predecessor before publication. Never accept it from a renderer.
type persistentObjectRef struct {
	intent          objectIntent
	digest          [48]byte
	size, priorSize int
}
type pendingObjectSet struct {
	request objectPlanRequest
	refs    []persistentObjectRef
}

// Check the complete cut against the independently trusted current/desired
// selection. The cut itself must be trusted host state; membership and hash
// checking alone do not establish that a new ciphertext contains intended data.
func verifyObjectRefs(ctx context.Context, store objectBlobStore, selected objectSelection, cut *pendingObjectSet) error {
	if cut == nil || cut.request != selected.request || store.workspace != cut.request.workspace || !store.valid() || len(cut.refs) == 0 || len(cut.refs) > len(selected.current)+len(selected.desired) {
		return errRevision
	}
	seen := map[objectSourceKey]bool{}
	oldDigests, newDigests := map[[48]byte]bool{}, map[[48]byte]bool{}
	for _, prior := range selected.current {
		oldDigests[prior.ciphertext] = true
	}
	oldCount, newCount := 0, 0
	oldBudget, newBudget := objectStageLimit, objectStageLimit
	for _, r := range cut.refs {
		if e := ctx.Err(); e != nil {
			return e
		}
		i := r.intent
		old, had := selected.current[i.key]
		next, has := selected.desired[i.key]
		if seen[i.key] || (!had && !has) || i.prior != old || i.target != next {
			return errRevision
		}
		seen[i.key] = true
		if had {
			oldCount++
			if r.priorSize <= 0 || r.priorSize > oldBudget {
				return errRevision
			}
			b, e := store.read(ctx, old.ciphertext)
			valid := e == nil && len(b) == r.priorSize
			clear(b)
			if !valid {
				return errRevision
			}
			oldBudget -= r.priorSize
		} else if r.priorSize != 0 {
			return errRevision
		}
		switch i.action {
		case "remove":
			if !had || has || r.digest != ([48]byte{}) || r.size != 0 {
				return errRevision
			}
			continue
		case "reuse":
			if !had || !has || old.target != next || r.digest != old.ciphertext || r.size != r.priorSize {
				return errRevision
			}
		case "create":
			if had || !has || oldDigests[r.digest] {
				return errRevision
			}
		case "update", "reprotect":
			if !had || !has || old.target.id != next.id || oldDigests[r.digest] || (i.action == "reprotect" && old.target.protection == next.protection) {
				return errRevision
			}
		default:
			return errRevision
		}
		newCount++
		if r.digest == ([48]byte{}) || newDigests[r.digest] || r.size <= 0 || r.size > newBudget {
			return errRevision
		}
		newDigests[r.digest] = true
		newBudget -= r.size
		if i.action != "reuse" {
			b, e := store.read(ctx, r.digest)
			valid := e == nil && len(b) == r.size
			clear(b)
			if !valid {
				return errRevision
			}
		}
	}
	if oldCount != len(selected.current) || newCount != len(selected.desired) {
		return errRevision
	}
	return ctx.Err()
}

// Build and persist only an internally verified stage. A failure can leave
// unreferenced blobs, but returns no cut and never writes a head/index. All
// prior objects, including removals, must still exist. No physical deletion.
// Authorization is sampled, not linearized; publication must recheck it.
func persistObjectRefs(ctx context.Context, store objectBlobStore, q objectPlanRequest, before, after []byte, selected objectSelection, fresh func(context.Context, objectPlanRequest) bool, permit func(context.Context, objectPlanRequest, objectIntent) bool, provider objectStageProvider) (*pendingObjectSet, error) {
	if store.workspace != q.workspace || !store.valid() {
		return nil, errRevision
	}
	stage, e := stageObjects(ctx, q, before, after, selected, fresh, permit, provider)
	if e != nil {
		return nil, e
	}
	defer stage.clear()
	check := func(i objectIntent) error {
		if e := ctx.Err(); e != nil {
			return e
		}
		if !fresh(ctx, q) || !permit(ctx, q, i) {
			return errPermission
		}
		if i.action == "update" && i.prior.target.protection != i.target.protection {
			i.action = "reprotect"
			if !permit(ctx, q, i) {
				return errPermission
			}
		}
		return ctx.Err()
	}
	cut := &pendingObjectSet{request: q, refs: make([]persistentObjectRef, 0, len(stage.changes))}
	oldBudget := objectStageLimit
	// Preflight every prior reference before writing any new ciphertext.
	for _, c := range stage.changes {
		i := c.intent
		if e = check(i); e != nil {
			return nil, e
		}
		r := persistentObjectRef{intent: i, digest: c.digest, size: len(c.sealed)}
		if i.action != "create" {
			b, err := store.read(ctx, i.prior.ciphertext)
			r.priorSize = len(b)
			clear(b)
			if err != nil || r.priorSize <= 0 || r.priorSize > oldBudget {
				return nil, errRevision
			}
			oldBudget -= r.priorSize
		}
		if i.action == "reuse" {
			r.size = r.priorSize
		}
		cut.refs = append(cut.refs, r)
	}
	for _, c := range stage.changes {
		if e = check(c.intent); e != nil {
			return nil, e
		}
		if len(c.sealed) > 0 {
			if _, e = store.put(ctx, c.digest, c.sealed); e != nil {
				return nil, e
			}
		}
	}
	if e = verifyObjectRefs(ctx, store, selected, cut); e != nil {
		return nil, e
	}
	for _, r := range cut.refs {
		if e = check(r.intent); e != nil {
			return nil, e
		}
	}
	return cut, nil
}
