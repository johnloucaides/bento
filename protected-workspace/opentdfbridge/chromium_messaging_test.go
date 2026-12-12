//go:build linux

package opentdfbridge

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"net"
	"strings"
	"testing"
)

const fixtureOrigin = "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/"

func chromiumRequest(t *testing.T, w *bytes.Buffer, method string, p any) {
	t.Helper()
	raw, e := json.Marshal(map[string]any{"id": strings.Repeat("a", 32), "method": method, "params": p})
	if e != nil {
		t.Fatal(e)
	}
	if e = binary.Write(w, binary.NativeEndian, uint32(len(raw))); e != nil {
		t.Fatal(e)
	}
	w.Write(raw)
}
func TestChromiumNativeMessaging(t *testing.T) {
	s := publishedFixture(t)
	createPublished(t, s, "blank", nil)
	h := publishedHost{s, allowPublished, nil}
	b := bridgeFixture(t, "catalog", func() bool { return true }, nil, func(ctx context.Context, c net.Conn) error { return serveScoped(ctx, c, h, nil, nil) })
	var in, out bytes.Buffer
	chromiumRequest(t, &in, "list", map[string]any{"query": "", "cursor": nil, "limit": 50})
	chromiumRequest(t, &in, "close", map[string]any{})
	if e := serveChromiumMessaging(b, fixtureOrigin, []string{fixtureOrigin}, &in, &out); e != nil {
		t.Fatal(e)
	}
	for _, method := range []string{"list", "close"} {
		raw, e := chromiumRead(&out)
		if e != nil {
			t.Fatal(e)
		}
		var r channelResponse
		if json.Unmarshal(raw, &r) != nil || r.Error != "" {
			t.Fatal(r)
		}
		if method == "list" && len(r.Result.(map[string]any)["entries"].([]any)) != 1 {
			t.Fatal(r)
		}
		if method == "close" && r.Result != "closed" {
			t.Fatal(r)
		}
	}
	if out.Len() != 0 {
		t.Fatal("trailing output")
	}
}
func TestChromiumNativeMessagingBounds(t *testing.T) {
	for _, n := range []uint32{0, graphicalRequestLimit + 1} {
		var b bytes.Buffer
		binary.Write(&b, binary.NativeEndian, n)
		if _, e := chromiumRead(&b); e == nil {
			t.Fatal(n)
		}
	}
	if e := chromiumWrite(&bytes.Buffer{}, []byte(`"`+strings.Repeat("x", chromiumReplyLimit)+`"`)); e == nil {
		t.Fatal("oversize reply")
	}
	for _, args := range [][]string{nil, {"chrome-extension://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/"}, {fixtureOrigin, "extra"}} {
		if chromiumOrigin(fixtureOrigin, args) {
			t.Fatal(args)
		}
	}
	if chromiumOrigin("file:///tmp/", []string{"file:///tmp/"}) {
		t.Fatal("invalid origin")
	}
}
