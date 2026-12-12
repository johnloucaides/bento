//go:build linux

package opentdfbridge

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"flag"
	"net"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// Test-only native executable. Never install against real workspace roots.
func TestChromiumNativeChild(t *testing.T) {
	if os.Getenv("BENTO_CHROMIUM_SYNTHETIC") != "1" {
		t.Skip("synthetic child only")
	}
	os.Exit(runChromiumFixture()) // suppress testing package stdout protocol contamination
}
func runChromiumFixture() int {
	origin := os.Getenv("BENTO_CHROMIUM_FIXTURE_ORIGIN")
	if !chromiumOrigin(origin, flag.Args()) {
		return 1
	}
	dir, e := os.MkdirTemp("", "bento-chromium-synthetic-")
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
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	s := creationService{root, registry, "synthetic", publishedTestCipher{a}, func() bool { return true }}
	op, e := s.reserve(ctx, "blank")
	if e != nil {
		return 1
	}
	if _, e = s.complete(ctx, op, nil); e != nil {
		return 1
	}
	h := publishedHost{s, allowPublished, nil}
	left, right := net.Pipe()
	b, e := newGraphicalBridge(ctx, left, "catalog", func() bool { return true }, nil)
	if e != nil {
		right.Close()
		return 1
	}
	defer b.Close()
	done := make(chan error, 1)
	go func() { defer right.Close(); done <- serveScoped(b.ctx, right, h, nil, nil) }()
	// Unblock the native process on timeout/disconnect; only fixture stdio.
	stop := context.AfterFunc(ctx, func() { _ = os.Stdin.Close(); _ = os.Stdout.Close() })
	defer stop()
	e = serveChromiumMessaging(b, origin, flag.Args(), os.Stdin, os.Stdout)
	b.Close()
	select {
	case <-done:
	case <-ctx.Done():
		return 1
	}
	if e != nil {
		return 1
	}
	return 0
}
