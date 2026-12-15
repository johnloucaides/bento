//go:build linux

package opentdfbridge

import (
	"bytes"
	"context"
	"crypto/sha512"
	"os"
	"path/filepath"
	"sync"
	"testing"
)

func blobFixture(t *testing.T) objectBlobStore {
	t.Helper()
	d := filepath.Join(t.TempDir(), "blobs")
	if e := os.Mkdir(d, 0700); e != nil {
		t.Fatal(e)
	}
	return objectBlobStore{d, planRequest("doc", "bento/type").workspace}
}

func TestPublishedObjectBlobRoundTrip(t *testing.T) {
	s := blobFixture(t)
	ctx := context.Background()
	b := []byte("synthetic ciphertext")
	d := sha512.Sum384(b)
	created, e := s.put(ctx, d, b)
	if e != nil || !created {
		t.Fatal(created, e)
	}
	before, e := os.Stat(s.path(d))
	if e != nil || before.Mode().Perm() != 0400 {
		t.Fatal(e)
	}
	// New store handle and exact retry preserve the same inode.
	reopened := objectBlobStore{s.dir, s.workspace}
	created, e = reopened.put(ctx, d, b)
	if e != nil || created {
		t.Fatal(created, e)
	}
	after, e := os.Stat(s.path(d))
	if e != nil || !os.SameFile(before, after) {
		t.Fatal("retry replaced inode", e)
	}
	got, e := reopened.read(ctx, d)
	if e != nil || !bytes.Equal(got, b) {
		t.Fatal(e)
	}
	got[0] ^= 1
	got, e = reopened.read(ctx, d)
	if e != nil || !bytes.Equal(got, b) {
		t.Fatal("read aliases disk", e)
	}
	files, e := os.ReadDir(s.dir)
	if e != nil || len(files) != 1 {
		t.Fatal("unexpected files", e)
	}
}

func TestPublishedObjectBlobReject(t *testing.T) {
	ctx := context.Background()
	b := []byte("synthetic ciphertext")
	d := sha512.Sum384(b)
	for _, tc := range []struct {
		name string
		make func(*testing.T, objectBlobStore)
	}{
		{"corrupt existing", func(t *testing.T, s objectBlobStore) {
			bad := bytes.Clone(b)
			bad[0] ^= 1
			if e := os.WriteFile(s.path(d), bad, 0400); e != nil {
				t.Fatal(e)
			}
		}},
		{"wrong mode", func(t *testing.T, s objectBlobStore) {
			if e := os.WriteFile(s.path(d), b, 0600); e != nil {
				t.Fatal(e)
			}
		}},
		{"symlink", func(t *testing.T, s objectBlobStore) {
			p := filepath.Join(t.TempDir(), "target")
			if e := os.WriteFile(p, b, 0400); e != nil {
				t.Fatal(e)
			}
			if e := os.Symlink(p, s.path(d)); e != nil {
				t.Fatal(e)
			}
		}},
		{"directory", func(t *testing.T, s objectBlobStore) {
			if e := os.Mkdir(s.path(d), 0700); e != nil {
				t.Fatal(e)
			}
		}},
		{"empty", func(t *testing.T, s objectBlobStore) {
			if e := os.WriteFile(s.path(d), nil, 0400); e != nil {
				t.Fatal(e)
			}
		}},
		{"oversized sparse file", func(t *testing.T, s objectBlobStore) {
			f, e := os.OpenFile(s.path(d), os.O_CREATE|os.O_WRONLY, 0400)
			if e != nil {
				t.Fatal(e)
			}
			defer f.Close()
			if e = f.Truncate(objectStageLimit + 1); e != nil {
				t.Fatal(e)
			}
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := blobFixture(t)
			tc.make(t, s)
			before, e := os.Lstat(s.path(d))
			if e != nil {
				t.Fatal(e)
			}
			if got, e := s.read(ctx, d); e == nil || got != nil {
				t.Fatal("read accepted")
			}
			if created, e := s.put(ctx, d, b); e == nil || created {
				t.Fatal("write accepted")
			}
			after, e := os.Lstat(s.path(d))
			if e != nil || !os.SameFile(before, after) {
				t.Fatal("existing inode replaced", e)
			}
		})
	}
	t.Run("wrong digest and cancellation", func(t *testing.T) {
		s := blobFixture(t)
		wrong := d
		wrong[0] ^= 1
		if created, e := s.put(ctx, wrong, b); e == nil || created {
			t.Fatal("digest mismatch")
		}
		cancelled, cancel := context.WithCancel(ctx)
		cancel()
		if created, e := s.put(cancelled, d, b); e == nil || created {
			t.Fatal("cancelled write")
		}
		if got, e := s.read(cancelled, d); e == nil || got != nil {
			t.Fatal("cancelled read")
		}
		files, e := os.ReadDir(s.dir)
		if e != nil || len(files) != 0 {
			t.Fatal("unexpected files", e)
		}
	})
}

func TestPublishedObjectBlobConcurrent(t *testing.T) {
	s := blobFixture(t)
	b := []byte("same verified ciphertext")
	d := sha512.Sum384(b)
	var wg sync.WaitGroup
	type result struct {
		created bool
		err     error
	}
	results := make(chan result, 12)
	for i := 0; i < 12; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			created, e := s.put(context.Background(), d, b)
			results <- result{created, e}
		}()
	}
	wg.Wait()
	close(results)
	n := 0
	for r := range results {
		if r.err != nil {
			t.Fatal(r.err)
		}
		if r.created {
			n++
		}
	}
	files, e := os.ReadDir(s.dir)
	if n != 1 || e != nil || len(files) != 1 {
		t.Fatal(n, len(files), e)
	}
}

func TestPublishedObjectBlobStagedEdit(t *testing.T) {
	ctx := context.Background()
	data := slidePartsFixture(t)
	q := planRequest("sample-deck", "bento/slides")
	after := bytes.Replace(data, []byte("ALICE SAMPLE NOTES"), []byte("ALICE UPDATED NOTES"), 1)
	selection, provider := stageSetup(t, q, data, after)
	store := blobFixture(t)
	for k, p := range selection.current {
		if created, e := store.put(ctx, p.ciphertext, provider.stored[k]); e != nil || !created {
			t.Fatal(e)
		}
	}
	staged, e := stageObjects(ctx, q, data, after, selection, bindingFresh, bindingPermit, provider)
	if e != nil {
		t.Fatal(e)
	}
	defer staged.clear()
	newBytes, reused := 0, 0
	for _, c := range staged.changes {
		switch c.intent.action {
		case "update":
			if created, e := store.put(ctx, c.digest, c.sealed); e != nil || !created {
				t.Fatal(e)
			}
			newBytes += len(c.sealed)
		case "reuse":
			got, e := store.read(ctx, c.digest)
			if e != nil || !bytes.Equal(got, provider.stored[c.intent.key]) {
				t.Fatal(e)
			}
			reused++
		default:
			t.Fatal(c.intent.action)
		}
	}
	files, e := os.ReadDir(store.dir)
	if e != nil || len(files) != 11 || newBytes != 49 || reused != 9 {
		t.Fatal(len(files), newBytes, reused, e)
	}
	// Prior version still exists; no head/index or publication was written.
	for _, f := range files {
		if filepath.Ext(f.Name()) != ".blob" {
			t.Fatal("unexpected publication", f.Name())
		}
	}
	t.Logf("new durable ciphertext payload=%d bytes; reused=%d; retained blobs=%d", newBytes, reused, len(files))
}
