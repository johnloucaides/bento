//go:build linux

package opentdfbridge

import (
	"bytes"
	"context"
	"crypto/sha512"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"testing"
	"time"
)

func recoveryStatus(context.Context, objectPlanRequest, [48]byte) bool { return true }

func (f publicationFixture) confirm(ctx context.Context, current [48]byte, verify objectRecordVerifier, status objectStatusPermit) ([48]byte, error) {
	return f.head.confirmCurrent(ctx, f.blobs, f.selected, f.cut, f.expected, current, f.record, verify, status)
}

func TestPublishedObjectRecoveryExact(t *testing.T) {
	ctx := context.Background()
	for _, genesis := range []bool{true, false} {
		name := "update"
		if genesis {
			name = "genesis"
		}
		t.Run(name, func(t *testing.T) {
			f := publicationSetup(t, genesis)
			lost := func(_ context.Context, _, _ [48]byte, _ *pendingObjectSet, commit func() error) error {
				if e := commit(); e != nil {
					return e
				}
				return errPermission
			}
			if d, e := f.publish(ctx, f.verifier(), lost); e == nil || d != ([48]byte{}) {
				t.Fatal("expected uncertain outcome", e)
			}
			want := sha512.Sum384(f.record)
			before, e := os.Stat(filepath.Join(f.head.dir, "head.record"))
			if e != nil {
				t.Fatal(e)
			}
			// Fresh handle, independently supplied fixture pin, current status
			// authorization. Never invoke the old write gate again.
			f.head = objectHeadStore{f.head.dir, f.head.workspace}
			for j := 0; j < 2; j++ {
				if d, e := f.confirm(ctx, want, f.verifier(), recoveryStatus); e != nil || d != want {
					t.Fatal("exact confirmation failed", e)
				}
			}
			after, e := os.Stat(filepath.Join(f.head.dir, "head.record"))
			if e != nil || !os.SameFile(before, after) {
				t.Fatal("confirmation rewrote head", e)
			}
		})
	}
}

func TestPublishedObjectRecoveryDenials(t *testing.T) {
	ctx := context.Background()
	for _, mode := range []string{"archived only", "wrong current pin", "different record", "wrong predecessor", "missing verifier", "historical verifier denies", "missing status", "status denied", "status revoked", "missing archive", "missing predecessor archive", "missing dependency", "advanced head", "cancelled"} {
		t.Run(mode, func(t *testing.T) {
			f := publicationSetup(t, false)
			want := sha512.Sum384(f.record)
			if mode == "archived only" {
				if _, e := (objectBlobStore{f.head.dir, f.head.workspace}).put(ctx, want, f.record); e != nil {
					t.Fatal(e)
				}
			} else if _, e := f.publish(ctx, f.verifier(), publicationAllow); e != nil {
				t.Fatal(e)
			}
			verify, status := f.verifier(), objectStatusPermit(recoveryStatus)
			call, cancel := context.WithCancel(ctx)
			defer cancel()
			switch mode {
			case "wrong current pin":
				want[0] ^= 1
			case "different record":
				f.record = []byte("not the committed record")
			case "wrong predecessor":
				f.expected[0] ^= 1
			case "missing verifier":
				verify = nil
			case "historical verifier denies":
				verify = func(context.Context, [48]byte, []byte, objectSelection, *pendingObjectSet) error {
					return errPermission
				}
			case "missing status":
				status = nil
			case "status denied":
				status = func(context.Context, objectPlanRequest, [48]byte) bool { return false }
			case "status revoked":
				n := 0
				status = func(context.Context, objectPlanRequest, [48]byte) bool { n++; return n < 3 }
			case "missing archive":
				if e := os.Remove((objectBlobStore{f.head.dir, f.head.workspace}).path(want)); e != nil {
					t.Fatal(e)
				}
			case "missing predecessor archive":
				if e := os.Remove((objectBlobStore{f.head.dir, f.head.workspace}).path(f.expected)); e != nil {
					t.Fatal(e)
				}
			case "missing dependency":
				if e := os.Remove(f.blobs.path(f.cut.refs[0].digest)); e != nil {
					t.Fatal(e)
				}
			case "advanced head":
				if e := publish(f.head.dir, "head.record", []byte("later head")); e != nil {
					t.Fatal(e)
				}
			case "cancelled":
				cancel()
			}
			before, e := f.head.read()
			if e != nil {
				t.Fatal(e)
			}
			if d, e := f.confirm(call, want, verify, status); e == nil || d != ([48]byte{}) {
				t.Fatal("invalid confirmation", e)
			}
			f.requireHead(t, before)
		})
	}
}

// The child uses the actual local publisher, and is killed in its gate either
// before commit or after successful commit. The record-only case explicitly
// stages an immutable record, modeling the gap before head rename; it is not
// a hook at an exact internal filesystem instruction.
type recoveryCrashInfo struct {
	Dir, Workspace string
	Prior, Record  []byte
}

func TestPublishedObjectRecoveryChild(t *testing.T) {
	mode := os.Getenv("FORGE_TEST_RECOVERY_CRASH")
	if mode == "" {
		return
	}
	if mode != "before" && mode != "record-only" && mode != "after" {
		t.Fatal("invalid fixture mode")
	}
	f := publicationSetup(t, false)
	info, e := json.Marshal(recoveryCrashInfo{f.head.dir, f.head.workspace, f.prior, f.record})
	if e != nil {
		t.Fatal(e)
	}
	if e = os.WriteFile(os.Getenv("FORGE_TEST_RECOVERY_INFO"), info, 0600); e != nil {
		t.Fatal(e)
	}
	gate := func(ctx context.Context, _, digest [48]byte, _ *pendingObjectSet, commit func() error) error {
		if mode == "record-only" {
			if _, e := (objectBlobStore{f.head.dir, f.head.workspace}).put(ctx, digest, f.record); e != nil {
				return e
			}
		}
		if mode == "after" {
			if e := commit(); e != nil {
				return e
			}
		}
		return syscall.Kill(os.Getpid(), syscall.SIGKILL)
	}
	_, e = f.publish(context.Background(), f.verifier(), gate)
	t.Fatal("child was not killed", e)
}

func TestPublishedObjectRecoveryProcessCrash(t *testing.T) {
	for _, mode := range []string{"before", "record-only", "after"} {
		t.Run(mode, func(t *testing.T) {
			dir := t.TempDir()
			infoPath := filepath.Join(dir, "info.json")
			ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
			defer cancel()
			cmd := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestPublishedObjectRecoveryChild$")
			cmd.Env = append(os.Environ(), "TMPDIR="+dir, "FORGE_TEST_RECOVERY_CRASH="+mode, "FORGE_TEST_RECOVERY_INFO="+infoPath)
			out, e := cmd.CombinedOutput()
			x, ok := e.(*exec.ExitError)
			if !ok || x.Sys().(syscall.WaitStatus).Signal() != syscall.SIGKILL || ctx.Err() != nil {
				t.Fatal("expected child SIGKILL", e, string(out))
			}
			b, e := os.ReadFile(infoPath)
			if e != nil {
				t.Fatal(e)
			}
			var info recoveryCrashInfo
			if e = json.Unmarshal(b, &info); e != nil {
				t.Fatal(e)
			}
			s := objectHeadStore{info.Dir, info.Workspace}
			// The OS releases the dead process's flock. Inspect only while held.
			lock := revisionStore{dir: s.dir}
			unlock, e := lock.lock(ctx)
			if e != nil {
				t.Fatal(e)
			}
			defer unlock()
			want := info.Prior
			if mode == "after" {
				want = info.Record
			}
			got, e := s.read()
			if e != nil || !bytes.Equal(want, got) {
				t.Fatal("wrong crash head", e)
			}
			records := objectBlobStore{s.dir, s.workspace}
			prior, e := records.read(ctx, sha512.Sum384(info.Prior))
			if e != nil || !bytes.Equal(prior, info.Prior) {
				t.Fatal("lost predecessor", e)
			}
			candidate, e := records.read(ctx, sha512.Sum384(info.Record))
			if mode == "before" {
				if e == nil || candidate != nil {
					t.Fatal("unexpected archive")
				}
			} else if e != nil || !bytes.Equal(candidate, info.Record) {
				t.Fatal("missing archived candidate", e)
			}
		})
	}
}
