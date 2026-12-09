package opentdfbridge

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"net"
	"testing"
	"time"
)

type revisionFixture struct {
	calls int
	data  []byte
}

func (f *revisionFixture) Read(_ context.Context, id string) ([]byte, error) {
	return append([]byte(nil), f.data...), nil
}
func (f *revisionFixture) Commit(_ context.Context, base, op string, data []byte) (string, error) {
	f.calls++
	return cid("b"), nil
}
func startChannel(t *testing.T, c catalogAPI, e *editorChannel, d diagnosticAPI) (net.Conn, chan error) {
	t.Helper()
	a, b := net.Pipe()
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	t.Cleanup(func() { a.Close() })
	a.SetDeadline(time.Now().Add(5 * time.Second))
	done := make(chan error, 1)
	go func() { done <- serveScoped(ctx, b, c, e, d) }()
	return a, done
}
func call(t *testing.T, c net.Conn, method string, p any) channelResponse {
	t.Helper()
	raw, _ := json.Marshal(p)
	if e := writeFrame(c, channelRequest{cid("1"), method, raw}); e != nil {
		t.Fatal(e)
	}
	b, e := readFrame(c)
	if e != nil {
		t.Fatal(e)
	}
	var r channelResponse
	if e = json.Unmarshal(b, &r); e != nil || r.ID != cid("1") {
		t.Fatal(r, e)
	}
	return r
}
func kind(r channelResponse) string {
	if m, ok := r.Result.(map[string]any); ok {
		v, _ := m["kind"].(string)
		return v
	}
	return ""
}
func TestScopedEditor(t *testing.T) {
	f := &revisionFixture{data: []byte(documentFixture)}
	s := &editorChannel{revisions: f, revision: cid("a"), documentID: "doc-a", mode: "edit", allow: func(bool) bool { return true }}
	c, done := startChannel(t, nil, s, nil)
	empty := map[string]any{}
	if r := call(t, c, "list", empty); r.Error != "denied" {
		t.Fatal(r)
	}
	if r := call(t, c, "open", empty); r.Error != "" {
		t.Fatal(r)
	}
	p := map[string]string{"base": cid("a"), "operation": cid("2"), "json": documentFixture}
	if r := call(t, c, "commit", p); kind(r) != "committed" {
		t.Fatal(r)
	}
	if r := call(t, c, "commit", p); kind(r) != "committed" {
		t.Fatal(r)
	}
	p["operation"] = cid("3")
	if r := call(t, c, "commit", p); kind(r) != "conflict" {
		t.Fatal(r)
	}
	p["base"] = cid("b")
	p["json"] = `{"format":"bento/slides","docId":"wrong"}`
	if r := call(t, c, "commit", p); r.Error != "invalid" {
		t.Fatal(r)
	}
	if f.calls != 2 {
		t.Fatal(f.calls)
	}
	if r := call(t, c, "close", empty); r.Result != "closed" {
		t.Fatal(r)
	}
	if e := <-done; e != nil {
		t.Fatal(e)
	}
}
func TestScopedReadOnly(t *testing.T) {
	f := &revisionFixture{data: []byte(documentFixture)}
	s := &editorChannel{revisions: f, revision: cid("a"), documentID: "doc-a", mode: "view", allow: func(bool) bool { return true }}
	c, _ := startChannel(t, nil, s, nil)
	if r := call(t, c, "open", map[string]any{}); r.Error != "" {
		t.Fatal(r)
	}
	if r := call(t, c, "commit", map[string]any{}); kind(r) != "denied" || f.calls != 0 {
		t.Fatal(r, f.calls)
	}
}
func TestOversizeFrame(t *testing.T) {
	f := &revisionFixture{data: []byte(documentFixture)}
	s := &editorChannel{revisions: f, revision: cid("a"), documentID: "doc-a", mode: "view", allow: func(bool) bool { return true }}
	c, done := startChannel(t, nil, s, nil)
	if e := binary.Write(c, binary.BigEndian, uint32(maxChannelFrame+1)); e != nil {
		t.Fatal(e)
	}
	if e := <-done; e != errChannel {
		t.Fatal(e)
	}
}
func TestScopedDiagnostics(t *testing.T) {
	ctx := context.Background()
	s, e := newInventorySnapshot(ctx, cid("a"), func(context.Context, string) ([]byte, error) { return []byte(documentFixture), nil }, func() bool { return true })
	if e != nil {
		t.Fatal(e)
	}
	c, done := startChannel(t, nil, nil, s)
	if r := call(t, c, "open", map[string]any{}); r.Error != "denied" {
		t.Fatal(r)
	}
	if r := call(t, c, "list", map[string]any{"revision": cid("a"), "cursor": nil, "limit": 3}); kind(r) != "page" {
		t.Fatal(r)
	}
	call(t, c, "close", map[string]any{})
	if e := <-done; e != nil {
		t.Fatal(e)
	}
	if p, _ := s.Page(ctx, cid("a"), nil, 1); p.Kind != "denied" {
		t.Fatal(p)
	}
}
