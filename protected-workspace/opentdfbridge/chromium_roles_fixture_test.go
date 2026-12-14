//go:build linux

package opentdfbridge

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"encoding/json"
	"flag"
	"net"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// Synthetic-only graphical qualification child. The supervisor, not a
// browser request, fixes the role. No production roots or credentials.
func TestChromiumRoleChild(t *testing.T) {
	if os.Getenv("BENTO_CHROMIUM_SYNTHETIC") != "1" {
		t.Skip("synthetic child only")
	}
	os.Exit(runChromiumRoleFixture())
}
func runChromiumRoleFixture() int {
	origin, role := os.Getenv("BENTO_CHROMIUM_FIXTURE_ORIGIN"), os.Getenv("BENTO_CHROMIUM_FIXTURE_ROLE")
	if !chromiumOrigin(origin, flag.Args()) || (role != "catalog" && role != "editor" && role != "inspector") {
		return 1
	}
	dir, e := os.MkdirTemp("", "bento-chromium-roles-")
	if e != nil {
		return 1
	}
	defer os.RemoveAll(dir)
	root, registry := filepath.Join(dir, "root"), filepath.Join(dir, "registry")
	for _, p := range []string{root, registry} {
		if os.Mkdir(p, 0700) != nil {
			return 1
		}
	}
	block, e := aes.NewCipher(make([]byte, 32))
	if e != nil {
		return 1
	}
	a, e := cipher.NewGCM(block)
	if e != nil {
		return 1
	}
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	s := creationService{root, registry, "synthetic", publishedTestCipher{a}, func() bool { return true }}
	kind := "blank"
 format := os.Getenv("BENTO_CHROMIUM_FIXTURE_FORMAT")
 if format != "" {
  if format != "bento/type" || role != "editor" { return 1 }
  kind = "blank-type"
 }
 op, e := s.reserve(ctx, kind)
	if e != nil {
		return 1
	}
	r, e := s.complete(ctx, op, nil)
	if e != nil {
		return 1
	}
	h := publishedHost{s, allowPublished, nil}
	var snap *InventorySnapshot
	if role == "inspector" {
		snap, e = h.inventory(ctx, r.Workspace, r.Revision)
		if e != nil {
			return 1
		}
		defer snap.Close()
	}
	left, right := net.Pipe()
	defer right.Close()
	b, e := newGraphicalBridge(ctx, left, role, func() bool { return true }, nil)
	if e != nil {
		return 1
	}
	defer b.Close()
	done := make(chan error, 1)
	go func() {
		defer right.Close()
		switch role {
		case "catalog":
			done <- serveScoped(b.ctx, right, h, nil, nil)
		case "editor":
			done <- h.editor(b.ctx, r.Workspace, r.Revision, "edit", right)
		case "inspector":
			done <- serveScoped(b.ctx, right, nil, nil, snap)
		}
	}()
	stop := context.AfterFunc(ctx, func() { _ = os.Stdin.Close(); _ = os.Stdout.Close() })
	defer stop()
	// Test-only unsolicited first frame; not part of the production protocol.
	// No role-switch RPC and no caller-selected workspace/revision.
	fields := map[string]string{"fixture": "synthetic-only", "role": role, "revision": r.Revision}
 if format != "" { fields["format"] = format }
 bootstrap, e := json.Marshal(fields)
	if e != nil || chromiumWrite(os.Stdout, bootstrap) != nil {
		return 1
	}
	e = serveChromiumMessaging(b, origin, flag.Args(), os.Stdin, os.Stdout)
	b.Close()
	select {
	case se := <-done:
		if se != nil && e == nil {
			return 1
		}
	case <-ctx.Done():
		return 1
	}
	if e != nil {
		return 1
	}
	return 0
}
