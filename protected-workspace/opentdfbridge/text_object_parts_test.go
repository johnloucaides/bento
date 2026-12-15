//go:build linux

package opentdfbridge

import (
	"bytes"
	"context"
	"crypto/sha512"
	"encoding/json"
	"reflect"
	"testing"
)

func textPartsFixture(t *testing.T) ([]byte, string) {
	t.Helper()
	ctx := context.Background()
	h, r, rev := portableFixture(t)
	s, e := h.store(r)
	if e != nil {
		t.Fatal(e)
	}
	data, e := s.read(ctx, rev)
	if e != nil {
		t.Fatal(e)
	}
	var doc map[string]any
	if e = json.Unmarshal(data, &doc); e != nil {
		t.Fatal(e)
	}
	doc["title"] = "Synthetic policy"
	doc["page"].(map[string]any)["header"] = "Sample header"
	doc["page"].(map[string]any)["numbering"] = "total"
	doc["body"] = []any{
		map[string]any{"id": "intro", "kind": "h1", "text": "Introduction 🧪", "marks": []any{map[string]any{"t": "b", "from": 0, "to": 12}}},
		map[string]any{"id": "private", "kind": "para", "text": "ALICE SYNTHETIC SECRET", "align": "right", "textStyles": []any{map[string]any{"kind": "size", "from": 0, "to": 5, "value": 24}}},
		map[string]any{"id": "cell1", "kind": "cell", "text": "Table A", "cell": map[string]any{"table": "table1", "cols": 2, "head": true}},
		map[string]any{"id": "cell2", "kind": "cell", "text": "Table B", "cell": map[string]any{"table": "table1", "cols": 2, "head": true}},
	}
	changed, e := json.Marshal(doc)
	if e != nil {
		t.Fatal(e)
	}
	if _, _, e = textProfile(changed); e != nil {
		t.Fatal(e)
	}
	op, _ := newRevisionID()
	next, e := s.commit(ctx, rev, op, changed)
	if e != nil {
		t.Fatal(e)
	}
	got, e := s.read(ctx, next)
	if e != nil || !bytes.Equal(got, changed) {
		t.Fatal("store round trip", e)
	}
	return got, r.DocumentID
}

func TestPublishedTextObjectParts(t *testing.T) {
	data, id := textPartsFixture(t)
	parts, e := splitTextParts(data)
	if e != nil || len(parts) != 6 {
		t.Fatal(e, len(parts))
	}
	defer clearTextParts(parts)
	for _, p := range parts {
		if p.id != "private" && bytes.Contains(p.data, []byte("ALICE SYNTHETIC SECRET")) {
			t.Fatal("duplicated block content in another object")
		}
	}
	got, e := joinTextParts(id, parts)
	if e != nil {
		t.Fatal(e)
	}
	var a, b any
	if json.Unmarshal(data, &a) != nil || json.Unmarshal(got, &b) != nil || !reflect.DeepEqual(a, b) {
		t.Fatal("document semantics changed")
	}
	reversed := append([]textPart(nil), parts...)
	for i, j := 0, len(reversed)-1; i < j; i, j = i+1, j-1 {
		reversed[i], reversed[j] = reversed[j], reversed[i]
	}
	again, e := joinTextParts(id, reversed)
	if e != nil || !bytes.Equal(again, got) {
		t.Fatal("transport order changed document", e)
	}
	// Changes confined to a block do not change the other source parts.
	edited := bytes.Replace(data, []byte("ALICE SYNTHETIC SECRET"), []byte("ALICE SYNTHETIC UPDATE"), 1)
	updated, e := splitTextParts(edited)
	if e != nil || len(updated) != len(parts) {
		t.Fatal(e)
	}
	defer clearTextParts(updated)
	for i, p := range parts {
		q := updated[i]
		if p.kind != q.kind || p.id != q.id || bytes.Equal(p.data, q.data) == (p.id == "private") {
			t.Fatal("unexpected part change", p.kind, p.id)
		}
	}
}

func TestPublishedTextObjectPartsReject(t *testing.T) {
	data, id := textPartsFixture(t)
	parts, e := splitTextParts(data)
	if e != nil {
		t.Fatal(e)
	}
	defer clearTextParts(parts)
	for _, tc := range []struct {
		name string
		edit func([]textPart) []textPart
	}{
		{"missing page", func(p []textPart) []textPart { return p[1:] }},
		{"missing block", func(p []textPart) []textPart { return append(p[:1], p[2:]...) }},
		{"missing root", func(p []textPart) []textPart { return p[:len(p)-1] }},
		{"duplicate", func(p []textPart) []textPart { return append(p, p[0]) }},
		{"unexpected block", func(p []textPart) []textPart {
			return append(p, textPart{"block", "extra", []byte(`{"id":"extra","kind":"para","text":""}`)})
		}},
		{"wrong page identity", func(p []textPart) []textPart { p[0].id = "other"; return p }},
		{"wrong block identity", func(p []textPart) []textPart { p[1].id = "other"; return p }},
		{"wrong root identity", func(p []textPart) []textPart { p[len(p)-1].id = "other"; return p }},
		{"unknown part", func(p []textPart) []textPart { p[0].kind = "other"; return p }},
		{"bad page", func(p []textPart) []textPart { p[0].data = []byte(`{}`); return p }},
		{"invalid block", func(p []textPart) []textPart {
			p[1].data = []byte(`{"id":"intro","kind":"script","text":"bad"}`)
			return p
		}},
		{"duplicate root refs", func(p []textPart) []textPart {
			i := len(p) - 1
			p[i].data = bytes.Replace(p[i].data, []byte(`"private"`), []byte(`"intro"`), 1)
			return p
		}},
		{"oversize", func(p []textPart) []textPart { p[0].data = make([]byte, textPartsLimit+1); return p }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, e := joinTextParts(id, tc.edit(append([]textPart(nil), parts...)))
			if e == nil || got != nil {
				t.Fatal("invalid parts accepted")
			}
		})
	}
	if got, e := joinTextParts("other", parts); e == nil || got != nil {
		t.Fatal("wrong document accepted")
	}
	if got, e := splitTextParts([]byte(`{"format":"bento/slides"}`)); e == nil || got != nil {
		t.Fatal("wrong profile accepted")
	}
}

func TestPublishedTextObjectPartsPQFixture(t *testing.T) {
	data, id := textPartsFixture(t)
	parts, e := splitTextParts(data)
	if e != nil {
		t.Fatal(e)
	}
	defer clearTextParts(parts)
	p := newPQFixtureProvider(t)
	alice, apub := p.key(t, "ML-KEM-1024", "parts-alice")
	bob, bpub := p.key(t, "ML-KEM-1024", "parts-bob")
	var opened []textPart
	defer func() { clearTextParts(opened) }()
	for _, part := range parts {
		who, priv, pub := "bob", bob, bpub
		if part.id == "private" {
			who, priv, pub = "alice", alice, apub
		}
		// Local test-only identity. The real Forge broker must issue object
		// and revision identifiers and bind them to qualified authority.
		scope := objectContext{"sample", part.kind + ":" + part.id, "fixture-revision", who, fixtureRepeat(1), fixtureRepeat(2), sha512.Sum384(pub)}
		sealed := objectSeal(t, p, scope, pub, part.data)
		got, err := objectDecrypt(t, p, sealed, priv)
		if err != nil || !bytes.Equal(got, part.data) {
			t.Fatal("independent part round trip", err)
		}
		if who == "alice" {
			if cross, err := objectDecrypt(t, p, sealed, bob); err == nil || cross != nil {
				t.Fatal("wrong recipient decrypted block")
			}
		}
		opened = append(opened, textPart{part.kind, part.id, got})
	}
	if _, e := joinTextParts(id, opened); e != nil {
		t.Fatal(e)
	}
	// A reader without the separately protected block cannot reconstruct an
	// editable document. Partial/redacted rendering requires a separate API.
	partial := append([]textPart(nil), opened[:2]...)
	partial = append(partial, opened[3:]...)
	if got, e := joinTextParts(id, partial); e == nil || got != nil {
		t.Fatal("partial document accepted")
	}
}
