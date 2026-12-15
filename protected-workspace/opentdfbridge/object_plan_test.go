//go:build linux

package opentdfbridge

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/png"
	"math/rand"
	"reflect"
	"strings"
	"testing"
)

func planRequest(doc, format string) objectPlanRequest {
	return objectPlanRequest{strings.Repeat("a", 32), doc, format, strings.Repeat("b", 32), strings.Repeat("c", 32)}
}
func planCounts(p *objectPlan) map[string]int {
	out := map[string]int{}
	for _, c := range p.changes {
		out[c.kind]++
	}
	return out
}
func requirePlanCounts(t *testing.T, p *objectPlan, want map[string]int) {
	t.Helper()
	if got := planCounts(p); !reflect.DeepEqual(got, want) {
		t.Fatal(got, want)
	}
	for _, c := range p.changes {
		if c.key.workspace != p.request.workspace || c.key.document != p.request.document || c.key.format != p.request.format {
			t.Fatal("scope mismatch")
		}
		if c.kind == "create" || c.kind == "update" {
			if len(c.data) == 0 || len(c.data) != c.afterBytes {
				t.Fatal("missing candidate bytes")
			}
		} else if c.data != nil {
			t.Fatal("unexpected plaintext copy")
		}
	}
}
func TestPublishedObjectPlanText(t *testing.T) {
	data, id := textPartsFixture(t)
	q := planRequest(id, "bento/type")
	t.Run("initial creation", func(t *testing.T) {
		create := q
		create.base = ""
		p, e := planObjects(create, nil, data)
		if e != nil {
			t.Fatal(e)
		}
		defer p.clear()
		requirePlanCounts(t, p, map[string]int{"create": 6})
	})
	t.Run("one block edit", func(t *testing.T) {
		after := bytes.Replace(data, []byte("ALICE SYNTHETIC SECRET"), []byte("ALICE SYNTHETIC UPDATE"), 1)
		p, e := planObjects(q, data, after)
		if e != nil {
			t.Fatal(e)
		}
		defer p.clear()
		requirePlanCounts(t, p, map[string]int{"update": 1, "unchanged": 5})
		for _, c := range p.changes {
			if c.kind == "update" {
				if c.key.id != "private" || !bytes.Contains(c.data, []byte("ALICE SYNTHETIC UPDATE")) {
					t.Fatal(c.key)
				}
				owned := c.data
				clear(after)
				if !bytes.Contains(owned, []byte("ALICE SYNTHETIC UPDATE")) {
					t.Fatal("aliased caller buffer")
				}
				p.clear()
				if !bytes.Equal(owned, make([]byte, len(owned))) {
					t.Fatal("plan clear failed")
				}
			}
		}
	})
	t.Run("add and remove block", func(t *testing.T) {
		var d map[string]any
		if e := json.Unmarshal(data, &d); e != nil {
			t.Fatal(e)
		}
		body := d["body"].([]any)
		body[1] = map[string]any{"id": "new-block", "kind": "para", "text": "Replacement"}
		d["body"] = body
		after, e := json.Marshal(d)
		if e != nil {
			t.Fatal(e)
		}
		p, e := planObjects(q, data, after)
		if e != nil {
			t.Fatal(e)
		}
		defer p.clear()
		requirePlanCounts(t, p, map[string]int{"create": 1, "remove": 1, "update": 1, "unchanged": 4})
		for _, c := range p.changes {
			if c.kind == "remove" && c.key.id != "private" || c.kind == "update" && c.key.kind != "root" {
				t.Fatal(c.key, c.kind)
			}
		}
	})
	t.Run("no change and deterministic order", func(t *testing.T) {
		a, e := planObjects(q, data, data)
		if e != nil {
			t.Fatal(e)
		}
		defer a.clear()
		b, e := planObjects(q, data, data)
		if e != nil {
			t.Fatal(e)
		}
		defer b.clear()
		requirePlanCounts(t, a, map[string]int{"unchanged": 6})
		if !reflect.DeepEqual(a, b) {
			t.Fatal("nondeterministic plan")
		}
	})
}
func TestPublishedObjectPlanSlides(t *testing.T) {
	data := slidePartsFixture(t)
	q := planRequest("sample-deck", "bento/slides")
	p, e := planObjects(q, data, bytes.Replace(data, []byte("Hello &amp; goodbye"), []byte("Updated"), 1))
	if e != nil {
		t.Fatal(e)
	}
	defer p.clear()
	requirePlanCounts(t, p, map[string]int{"update": 1, "unchanged": 9})
	for _, c := range p.changes {
		if c.kind == "update" && (c.key.kind != "element" || c.key.slide != "s1" || c.key.id != "t") {
			t.Fatal(c.key)
		}
		if c.key.kind == "asset" && c.kind != "unchanged" {
			t.Fatal("asset changed")
		}
	}
	var d map[string]any
	if e = json.Unmarshal(data, &d); e != nil {
		t.Fatal(e)
	}
	slides := d["slides"].([]any)
	slides[0], slides[1] = slides[1], slides[0]
	after, e := json.Marshal(d)
	if e != nil {
		t.Fatal(e)
	}
	p2, e := planObjects(q, data, after)
	if e != nil {
		t.Fatal(e)
	}
	defer p2.clear()
	requirePlanCounts(t, p2, map[string]int{"update": 1, "unchanged": 9})
	for _, c := range p2.changes {
		if c.kind == "update" && c.key.kind != "root" {
			t.Fatal("slide reorder changed non-root object")
		}
	}
}
func TestPublishedObjectPlanReject(t *testing.T) {
	data, id := textPartsFixture(t)
	q := planRequest(id, "bento/type")
	for _, tc := range []struct {
		name string
		edit func(*objectPlanRequest, *[]byte, *[]byte)
	}{
		{"wrong document", func(q *objectPlanRequest, a, b *[]byte) { q.document = "other" }},
		{"wrong format", func(q *objectPlanRequest, a, b *[]byte) { q.format = "bento/slides" }},
		{"wrong workspace", func(q *objectPlanRequest, a, b *[]byte) { q.workspace = "invalid" }},
		{"missing operation", func(q *objectPlanRequest, a, b *[]byte) { q.operation = "" }},
		{"missing base", func(q *objectPlanRequest, a, b *[]byte) { q.base = "" }},
		{"missing prior", func(q *objectPlanRequest, a, b *[]byte) { *a = nil }},
		{"empty prior", func(q *objectPlanRequest, a, b *[]byte) { *a = []byte{} }},
		{"malformed prior", func(q *objectPlanRequest, a, b *[]byte) { *a = []byte("{}") }},
		{"missing candidate", func(q *objectPlanRequest, a, b *[]byte) { *b = nil }},
		{"cross format candidate", func(q *objectPlanRequest, a, b *[]byte) { *b = []byte(slidePartsFixtureJSON) }},
		{"oversized candidate", func(q *objectPlanRequest, a, b *[]byte) { *b = make([]byte, textPartsLimit+1) }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r, a, b := q, data, data
			tc.edit(&r, &a, &b)
			if p, e := planObjects(r, a, b); e == nil || p != nil {
				t.Fatal("invalid plan accepted")
			}
		})
	}
}
func TestPublishedObjectPlanMediaWorkload(t *testing.T) {
	// Deterministic, actual PNG; no timing or encryption-throughput claim.
	im := image.NewNRGBA(image.Rect(0, 0, 512, 512))
	r := rand.New(rand.NewSource(42))
	if _, e := r.Read(im.Pix); e != nil {
		t.Fatal(e)
	}
	var img bytes.Buffer
	if e := png.Encode(&img, im); e != nil {
		t.Fatal(e)
	}
	var d map[string]any
	if e := json.Unmarshal([]byte(slidePartsFixtureJSON), &d); e != nil {
		t.Fatal(e)
	}
	d["assets"].(map[string]any)["shared"] = "data:image/png;base64," + base64.StdEncoding.EncodeToString(img.Bytes())
	before, e := json.Marshal(d)
	if e != nil {
		t.Fatal(e)
	}
	after := bytes.Replace(before, []byte("ALICE SAMPLE NOTES"), []byte("ALICE UPDATED NOTES"), 1)
	p, e := planObjects(planRequest("sample-deck", "bento/slides"), before, after)
	if e != nil {
		t.Fatal(e)
	}
	defer p.clear()
	requirePlanCounts(t, p, map[string]int{"update": 1, "unchanged": 9})
	changed, total := 0, 0
	for _, c := range p.changes {
		changed += len(c.data)
		total += c.afterBytes
	}
	if total < 1_000_000 || changed > 100 {
		t.Fatal(changed, total)
	}
	t.Logf("deck JSON=%d bytes; full parts=%d bytes; candidate update payload=%d bytes", len(after), total, changed)
}
