//go:build linux

package opentdfbridge

import (
	"bytes"
	"encoding/json"
)

// Host-internal decomposition of the admitted bento/type profile. This is
// NOT a portable encoding, canonical Forge identity, authority, or crypto
// API. Only call with authorized plaintext in trusted host memory. The
// root retains ordered block references, not their contents. All parts,
// including the root and page metadata, require independent protection.
const textPartsLimit = 6_000_000

type textPart struct {
	kind, id string
	data     []byte
}

func clearTextParts(parts []textPart) {
	for _, part := range parts {
		clear(part.data)
	}
}

func splitTextParts(data []byte) ([]textPart, error) {
	id, ro, e := textProfile(data)
	if e != nil || ro {
		return nil, errRevision
	}
	var root map[string]json.RawMessage
	if json.Unmarshal(data, &root) != nil {
		return nil, errRevision
	}
	defer func() {
		for _, v := range root {
			clear(v)
		}
	}()
	var blocks []json.RawMessage
	if json.Unmarshal(root["body"], &blocks) != nil {
		return nil, errRevision
	}
	defer func() {
		for _, b := range blocks {
			clear(b)
		}
	}()
	parts := []textPart{{"page", id, bytes.Clone(root["page"])}}
	ok := false
	defer func() {
		if !ok {
			clearTextParts(parts)
		}
	}()
	ids := make([]string, 0, len(blocks))
	for _, raw := range blocks {
		var b struct{ ID string }
		if json.Unmarshal(raw, &b) != nil || !textID.MatchString(b.ID) {
			return nil, errRevision
		}
		ids = append(ids, b.ID)
		parts = append(parts, textPart{"block", b.ID, bytes.Clone(raw)})
	}
	clear(root["page"])
	delete(root, "page")
	clear(root["body"])
	root["body"], e = json.Marshal(ids)
	if e != nil {
		return nil, errRevision
	}
	b, e := json.Marshal(root)
	if e != nil {
		return nil, errRevision
	}
	parts = append(parts, textPart{"root", id, b})
	// Refuse snapshots whose separated representation exceeds the same
	// conservative aggregate cap. Never silently drop parts.
	remaining := textPartsLimit
	for _, part := range parts {
		if len(part.data) == 0 || len(part.data) > remaining {
			return nil, errRevision
		}
		remaining -= len(part.data)
	}
	ok = true
	return parts, nil
}

// Reassemble only a complete, already authenticated and authorized part set.
// Expected document identity comes from the trusted caller, not from a part.
// Structural checks are not authenticity: policy, revision and ciphertext
// identity MUST be bound by the enclosing broker before invoking this helper.
// Missing parts never become empty paragraphs or an editable partial document.
func joinTextParts(expected string, parts []textPart) ([]byte, error) {
	if !textID.MatchString(expected) || len(parts) < 3 || len(parts) > 1002 {
		return nil, errRevision
	}
	var rootRaw, page json.RawMessage
	blocks := make(map[string]json.RawMessage, len(parts)-2)
	remaining := textPartsLimit
	for _, p := range parts {
		if len(p.data) == 0 || len(p.data) > remaining || !textID.MatchString(p.id) || !validScalarJSON(p.data) {
			return nil, errRevision
		}
		remaining -= len(p.data)
		switch p.kind {
		case "root":
			if rootRaw != nil || p.id != expected {
				return nil, errRevision
			}
			rootRaw = p.data
		case "page":
			if page != nil || p.id != expected {
				return nil, errRevision
			}
			page = p.data
		case "block":
			if _, exists := blocks[p.id]; exists {
				return nil, errRevision
			}
			b, ok := textObject(p.data, "id", "kind", "text", "marks", "cell", "align", "lh", "sb", "sa", "textStyles")
			id, valid := textString(b["id"], 128)
			for _, v := range b {
				clear(v)
			}
			if !ok || !valid || id != p.id {
				return nil, errRevision
			}
			blocks[p.id] = p.data
		default:
			return nil, errRevision
		}
	}
	root, ok := textObject(rootRaw, "format", "version", "docId", "title", "body", "footnotes", "revisions", "signatures", "readonly")
	if !ok || page == nil {
		return nil, errRevision
	}
	// Values decoded from rootRaw are independently allocated. Do not clear
	// page or block input bytes, which remain caller-owned.
	defer func() {
		for k, v := range root {
			if k != "page" {
				clear(v)
			}
		}
	}()
	id, ok := textString(root["docId"], 128)
	var ids []string
	if !ok || id != expected || json.Unmarshal(root["body"], &ids) != nil || len(ids) != len(blocks) || len(ids) == 0 {
		return nil, errRevision
	}
	ordered := make([]json.RawMessage, 0, len(ids))
	for _, id := range ids {
		b, ok := blocks[id]
		if !ok {
			return nil, errRevision
		}
		ordered = append(ordered, b)
		delete(blocks, id)
	}
	if len(blocks) != 0 {
		return nil, errRevision
	}
	clear(root["body"])
	var e error
	root["body"], e = json.Marshal(ordered)
	if e != nil {
		return nil, errRevision
	}
	root["page"] = page
	data, e := json.Marshal(root)
	if e != nil {
		return nil, errRevision
	}
	actual, ro, e := textProfile(data)
	if e != nil || ro || actual != expected {
		clear(data)
		return nil, errRevision
	}
	return data, nil
}
