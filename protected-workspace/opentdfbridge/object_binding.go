//go:build linux

package opentdfbridge

import (
	"bytes"
	"context"
)

// Host-private staging intent only. All selection, object IDs, prior references
// and protection contexts must come from an independently authenticated broker.
// These are not canonical Forge wire records or proof of provider admission.
type objectProtection struct {
	policy, label, recipient, key, profile [48]byte
	epoch                                  uint32
}

func (p objectProtection) valid() bool {
	zero := [48]byte{}
	return p.policy != zero && p.label != zero && p.recipient != zero && p.key != zero && p.profile != zero && p.epoch != 0
}

type objectTarget struct {
	id         string // opaque host-issued identity, not a source key or revision digest
	protection objectProtection
}
type objectPrior struct {
	target               objectTarget
	revision, ciphertext [48]byte
}
type objectSelection struct {
	request objectPlanRequest
	current map[objectSourceKey]objectPrior
	desired map[objectSourceKey]objectTarget
}
type objectIntent struct {
	key    objectSourceKey
	action string // create, update, remove, reuse, reprotect
	prior  objectPrior
	target objectTarget
}
type boundObjectChange struct {
	intent objectIntent
	data   []byte // owned candidate bytes for sealing; never retained for reuse/remove
}
type boundObjectPlan struct {
	request objectPlanRequest
	changes []boundObjectChange
}

func (p *boundObjectPlan) clear() {
	for i := range p.changes {
		clear(p.changes[i].data)
		p.changes[i].data = nil
	}
}

// The host must already have read authorization for both plaintext snapshots.
// Selection must be a stable trusted snapshot of the selected head and target
// policy. Callbacks are trusted, synchronous and must not mutate input maps or
// buffers. Freshness is sampled before and after the plan; this does not
// linearize revocation or authorize a later commit. Staging/publication must
// independently revalidate selection, authority and exact bytes.
func bindObjectPlan(ctx context.Context, q objectPlanRequest, before, after []byte, selected objectSelection, fresh func(context.Context, objectPlanRequest) bool, permit func(context.Context, objectPlanRequest, objectIntent) bool) (*boundObjectPlan, error) {
	check := func() error {
		if e := ctx.Err(); e != nil {
			return e
		}
		if fresh == nil || !fresh(ctx, q) {
			return errPermission
		}
		return ctx.Err()
	}
	if q != selected.request || permit == nil {
		return nil, errPermission
	}
	if e := check(); e != nil {
		return nil, e
	}
	plan, e := planObjects(q, before, after)
	if e != nil {
		return nil, e
	}
	defer plan.clear()
	// Exact membership and identity across the selected source cut. No omitted
	// or extraneous provider metadata, duplicate IDs, or reassignment on removal.
	oldCount, newCount := 0, 0
	ids := map[string]objectSourceKey{}
	revisions, ciphertexts := map[[48]byte]bool{}, map[[48]byte]bool{}
	zero := [48]byte{}
	claim := func(id string, k objectSourceKey) bool {
		if !revisionID(id) {
			return false
		}
		prior, exists := ids[id]
		if exists && prior != k {
			return false
		}
		ids[id] = k
		return true
	}
	for _, c := range plan.changes {
		old, had := selected.current[c.key]
		next, has := selected.desired[c.key]
		if had != (c.kind != "create") || has != (c.kind != "remove") {
			return nil, errRevision
		}
		if had {
			oldCount++
			if !claim(old.target.id, c.key) || !old.target.protection.valid() || old.revision == zero || old.ciphertext == zero || revisions[old.revision] || ciphertexts[old.ciphertext] {
				return nil, errRevision
			}
			revisions[old.revision], ciphertexts[old.ciphertext] = true, true
		}
		if has {
			newCount++
			if !claim(next.id, c.key) || !next.protection.valid() || (had && old.target.id != next.id) {
				return nil, errRevision
			}
		}
	}
	if oldCount != len(selected.current) || newCount != len(selected.desired) {
		return nil, errRevision
	}
	out := &boundObjectPlan{request: q, changes: make([]boundObjectChange, 0, len(plan.changes))}
	success := false
	defer func() {
		if !success {
			out.clear()
		}
	}()
	// A content edit that changes protection needs both permissions.
	allowed := func(intent objectIntent) bool {
		if ctx.Err() != nil || !permit(ctx, q, intent) {
			return false
		}
		if intent.action == "update" && intent.prior.target.protection != intent.target.protection {
			extra := intent
			extra.action = "reprotect"
			return ctx.Err() == nil && permit(ctx, q, extra)
		}
		return true
	}
	var candidate map[objectSourceKey][]byte
	defer func() { clearSourceParts(candidate) }()
	for _, c := range plan.changes {
		if e = check(); e != nil {
			return nil, e
		}
		old, next := selected.current[c.key], selected.desired[c.key]
		intent := objectIntent{key: c.key, action: c.kind, prior: old, target: next}
		changedProtection := c.kind != "create" && c.kind != "remove" && old.target.protection != next.protection
		if c.kind == "unchanged" {
			if changedProtection {
				intent.action = "reprotect"
			} else {
				intent.action = "reuse"
			}
		}
		if !allowed(intent) {
			return nil, errPermission
		}
		if e = ctx.Err(); e != nil {
			return nil, e
		}
		b := boundObjectChange{intent: intent}
		switch intent.action {
		case "create", "update":
			b.data = bytes.Clone(c.data)
		case "reprotect":
			if candidate == nil {
				candidate, e = sourceParts(q, after)
				if e != nil {
					return nil, e
				}
			}
			data, ok := candidate[c.key]
			if !ok || len(data) != c.afterBytes {
				return nil, errRevision
			}
			b.data = bytes.Clone(data)
		}
		out.changes = append(out.changes, b)
	}
	// Repeat all decisions before returning; this is not a transactional
	// revocation barrier. The caller must revalidate at commit.
	for _, b := range out.changes {
		if !allowed(b.intent) {
			return nil, errPermission
		}
	}
	if e = check(); e != nil {
		return nil, e
	}
	success = true
	return out, nil
}
