//go:build linux

package opentdfbridge

import (
	"bytes"
	"context"
	"crypto/sha512"
)

// Host-private staging contract, not a provider implementation or wire format.
// A qualified provider must authenticate exact scope, target protection context,
// operation and revision association. Outputs are owned buffers; inputs are
// immutable. Never adapt the existing classical SDK path to this interface.
type objectStageProvider interface {
	seal(context.Context, objectPlanRequest, objectIntent, []byte) ([]byte, error)
	openStaged(context.Context, objectPlanRequest, objectIntent, []byte) ([]byte, error)
	readReuse(context.Context, objectPlanRequest, objectIntent) ([]byte, error)
}

const objectStageLimit = 128 * 1024 * 1024

type stagedObject struct {
	intent objectIntent
	digest [48]byte
	sealed []byte // new ciphertext only; reuse retains exact prior reference
}
type stagedObjectPlan struct {
	request objectPlanRequest
	changes []stagedObject
}

func (p *stagedObjectPlan) clear() {
	for i := range p.changes {
		clear(p.changes[i].sealed)
		p.changes[i].sealed = nil
	}
}

// Build a fresh bound plan rather than accepting an externally assembled plan.
// Prior plaintext and selection must already be authenticated by the host.
// All new bytes are verified by reopening against expected context and content.
// Reuse requires the provider to authenticate prior context and return exact
// stored ciphertext; compare against the independently selected digest. No
// plaintext or canonical revision IDs are emitted. No persistent side effects,
// signing or publish authority. Provider methods may not publish or retain input.
func stageObjects(ctx context.Context, q objectPlanRequest, before, after []byte, selected objectSelection, fresh func(context.Context, objectPlanRequest) bool, permit func(context.Context, objectPlanRequest, objectIntent) bool, provider objectStageProvider) (*stagedObjectPlan, error) {
	if provider == nil {
		return nil, errPermission
	}
	plan, e := bindObjectPlan(ctx, q, before, after, selected, fresh, permit)
	if e != nil {
		return nil, e
	}
	defer plan.clear()
	check := func(i objectIntent) error {
		if e := ctx.Err(); e != nil {
			return e
		}
		if !fresh(ctx, q) || !permit(ctx, q, i) {
			return errPermission
		}
		if i.action == "update" && i.prior.target.protection != i.target.protection {
			x := i
			x.action = "reprotect"
			if !permit(ctx, q, x) {
				return errPermission
			}
		}
		return ctx.Err()
	}
	out := &stagedObjectPlan{request: q, changes: make([]stagedObject, 0, len(plan.changes))}
	success := false
	defer func() {
		if !success {
			out.clear()
		}
	}()
	remaining := objectStageLimit
	prior := map[[48]byte]bool{}
	seen := map[[48]byte]bool{}
	for _, b := range plan.changes {
		if b.intent.action != "create" {
			prior[b.intent.prior.ciphertext] = true
		}
	}
	for _, b := range plan.changes {
		i := b.intent
		if e = check(i); e != nil {
			return nil, e
		}
		s := stagedObject{intent: i}
		switch i.action {
		case "remove": // proposed tombstone only
		case "reuse":
			raw, err := provider.readReuse(ctx, q, i)
			if err != nil || len(raw) == 0 || len(raw) > remaining {
				clear(raw)
				return nil, errRevision
			}
			s.digest = sha512.Sum384(raw)
			remaining -= len(raw)
			clear(raw)
			if s.digest != i.prior.ciphertext || seen[s.digest] {
				return nil, errRevision
			}
		case "create", "update", "reprotect":
			raw, err := provider.seal(ctx, q, i, b.data)
			if err != nil || len(raw) == 0 || len(raw) > remaining {
				clear(raw)
				return nil, errRevision
			}
			s.sealed = bytes.Clone(raw)
			clear(raw)
			s.digest = sha512.Sum384(s.sealed)
			remaining -= len(s.sealed)
			if prior[s.digest] || seen[s.digest] {
				clear(s.sealed)
				return nil, errRevision
			}
			if e = check(i); e != nil {
				clear(s.sealed)
				return nil, e
			}
			plain, err := provider.openStaged(ctx, q, i, s.sealed)
			valid := err == nil && bytes.Equal(plain, b.data) && sha512.Sum384(s.sealed) == s.digest
			clear(plain)
			if !valid {
				clear(s.sealed)
				return nil, errRevision
			}
		default:
			return nil, errRevision
		}
		if i.action != "remove" {
			seen[s.digest] = true
		}
		out.changes = append(out.changes, s)
		if e = check(i); e != nil {
			return nil, e
		}
	}
	for _, s := range out.changes {
		if e = check(s.intent); e != nil {
			return nil, e
		}
	}
	if e = ctx.Err(); e != nil {
		return nil, e
	}
	success = true
	return out, nil
}
