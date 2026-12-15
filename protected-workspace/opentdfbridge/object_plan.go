//go:build linux

package opentdfbridge

import (
	"bytes"
	"sort"
)

// Host-private change plan, not a commit, authority decision, or wire format.
// The caller supplies authenticated current plaintext and a validated candidate.
// Source keys are stable within a document; the Forge broker must issue actual
// canonical object IDs. Equal plaintext is NOT permission to reuse ciphertext.
type objectPlanRequest struct {
	workspace, document, format, base, operation string
}
type objectSourceKey struct {
	workspace, document, format, kind, slide, id string
}
type objectChange struct {
	key                     objectSourceKey
	kind                    string // create, update, remove, unchanged
	beforeBytes, afterBytes int
	data                    []byte // owned candidate bytes for create/update only
}
type objectPlan struct {
	request objectPlanRequest
	changes []objectChange
}

func (p *objectPlan) clear() {
	for i := range p.changes {
		clear(p.changes[i].data)
		p.changes[i].data = nil
	}
}

func sourceParts(q objectPlanRequest, data []byte) (map[objectSourceKey][]byte, error) {
	if len(data) == 0 || len(data) > slidePartsLimit || (q.format == "bento/type" && len(data) > textPartsLimit) {
		return nil, errRevision
	}
	id, ro, e := documentIdentity(data)
	if e != nil || ro || id != q.document || documentFormat(data) != q.format {
		return nil, errRevision
	}
	out := map[objectSourceKey][]byte{}
	key := func(kind, slide, id string) objectSourceKey {
		return objectSourceKey{q.workspace, q.document, q.format, kind, slide, id}
	}
	switch q.format {
	case "bento/type":
		parts, e := splitTextParts(data)
		if e != nil {
			return nil, e
		}
		for _, p := range parts {
			out[key(p.kind, "", p.id)] = p.data
		}
	case "bento/slides":
		parts, e := splitSlideParts(data)
		if e != nil {
			return nil, e
		}
		for _, p := range parts {
			out[key(p.key.kind, p.key.slide, p.key.id)] = p.data
		}
	default:
		return nil, errRevision
	}
	return out, nil
}
func clearSourceParts(parts map[objectSourceKey][]byte) {
	for _, data := range parts {
		clear(data)
	}
}

// nil before means explicit creation; never treat malformed/missing prior data
// as an empty document. Both snapshots are structurally validated before any
// result is returned. Removed keys are proposed tombstones, not physical erasure.
// Exact part bytes are compared only inside this one authorized source scope.
// No plaintext digests, cross-object deduplication, persistence or policy bypass.
func planObjects(q objectPlanRequest, before, after []byte) (*objectPlan, error) {
	if !revisionID(q.workspace) || !textID.MatchString(q.document) || !revisionID(q.operation) || (q.format != "bento/type" && q.format != "bento/slides") || (before == nil && q.base != "") || (before != nil && !revisionID(q.base)) {
		return nil, errRevision
	}
	var old map[objectSourceKey][]byte
	if before != nil {
		var e error
		old, e = sourceParts(q, before)
		if e != nil {
			return nil, e
		}
		defer clearSourceParts(old)
	}
	next, e := sourceParts(q, after)
	if e != nil {
		return nil, e
	}
	defer clearSourceParts(next)
	keys := make([]objectSourceKey, 0, len(old)+len(next))
	for k := range old {
		keys = append(keys, k)
	}
	for k := range next {
		if _, ok := old[k]; !ok {
			keys = append(keys, k)
		}
	}
	sort.Slice(keys, func(i, j int) bool {
		a, b := keys[i], keys[j]
		if a.kind != b.kind {
			return a.kind < b.kind
		}
		if a.slide != b.slide {
			return a.slide < b.slide
		}
		return a.id < b.id
	})
	plan := &objectPlan{request: q, changes: make([]objectChange, 0, len(keys))}
	for _, k := range keys {
		a, had := old[k]
		b, has := next[k]
		c := objectChange{key: k, beforeBytes: len(a), afterBytes: len(b)}
		switch {
		case !had:
			c.kind = "create"
		case !has:
			c.kind = "remove"
		case bytes.Equal(a, b):
			c.kind = "unchanged"
		default:
			c.kind = "update"
		}
		if c.kind == "create" || c.kind == "update" {
			c.data = bytes.Clone(b)
		}
		plan.changes = append(plan.changes, c)
	}
	return plan, nil
}
