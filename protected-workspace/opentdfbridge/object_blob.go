//go:build linux

package opentdfbridge

import (
	"bytes"
	"context"
	"crypto/sha512"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"path/filepath"
	"syscall"
)

// Host-private ciphertext storage only. A broker provisions an exclusive
// private directory for one workspace. The directory and its ancestors must
// be trusted and stable; no renderer paths, hostile same-UID processes or
// untrusted filesystem are supported. Digest lookup is not authorization.
// No index, head, metadata, plaintext, deletion or publication capability.
type objectBlobStore struct {
	dir, workspace string
}

func (s objectBlobStore) valid() bool {
	return revisionID(s.workspace) && filepath.IsAbs(s.dir) && privateDirectory(s.dir)
}
func (s objectBlobStore) path(d [48]byte) string {
	return filepath.Join(s.dir, hex.EncodeToString(d[:])+".blob")
}

// Return only complete exact ciphertext, not partial data. No symlinks,
// nonregular files or unbounded reads. The caller owns returned bytes.
func (s objectBlobStore) read(ctx context.Context, d [48]byte) ([]byte, error) {
	if e := ctx.Err(); e != nil {
		return nil, e
	}
	if !s.valid() || d == ([48]byte{}) {
		return nil, errRevision
	}
	f, e := os.OpenFile(s.path(d), os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if e != nil {
		return nil, errRevision
	}
	defer f.Close()
	st, e := f.Stat()
	if e != nil || !st.Mode().IsRegular() || st.Mode().Perm() != 0400 || st.Size() <= 0 || st.Size() > objectStageLimit {
		return nil, errRevision
	}
	b, e := io.ReadAll(io.LimitReader(f, int64(objectStageLimit)+1))
	if e != nil || int64(len(b)) != st.Size() || sha512.Sum384(b) != d {
		clear(b)
		return nil, errRevision
	}
	if e = ctx.Err(); e != nil {
		clear(b)
		return nil, e
	}
	return b, nil
}

// Create-only publication of one blob (NOT a workspace commit). Write and
// fsync a private temporary inode, hard-link without replacement, remove the
// temporary name, fsync the directory, and verify exact bytes on readback.
// An identical existing blob is idempotent; a corrupt existing name is never
// repaired or overwritten. An uncertain failure may leave an orphan blob.
// Caller supplies immutable provider-verified ciphertext and expected digest.
func (s objectBlobStore) put(ctx context.Context, d [48]byte, sealed []byte) (bool, error) {
	if e := ctx.Err(); e != nil {
		return false, e
	}
	if !s.valid() || d == ([48]byte{}) || len(sealed) == 0 || len(sealed) > objectStageLimit || sha512.Sum384(sealed) != d {
		return false, errRevision
	}
	verify := func(created bool) (bool, error) {
		b, e := s.read(ctx, d)
		if e != nil {
			return false, e
		}
		defer clear(b)
		if !bytes.Equal(b, sealed) {
			return false, errRevision
		}
		if e = syncDirectory(s.dir); e != nil {
			return false, e
		}
		if e = ctx.Err(); e != nil {
			return false, e
		}
		return created, nil
	}
	// Fast path avoids writing a second temporary file on exact retry.
	if _, e := os.Lstat(s.path(d)); e == nil {
		return verify(false)
	} else if !errors.Is(e, os.ErrNotExist) {
		return false, errRevision
	}
	f, e := os.CreateTemp(s.dir, ".object-")
	if e != nil {
		return false, e
	}
	name := f.Name()
	defer os.Remove(name)
	defer f.Close()
	if n, e := f.Write(sealed); e != nil || n != len(sealed) {
		return false, errRevision
	}
	if e = f.Chmod(0400); e != nil {
		return false, e
	}
	if e = f.Sync(); e != nil {
		return false, e
	}
	if e = f.Close(); e != nil {
		return false, e
	}
	if e = ctx.Err(); e != nil {
		return false, e
	}
	created := true
	if e = os.Link(name, s.path(d)); e != nil {
		if !errors.Is(e, os.ErrExist) {
			return false, e
		}
		created = false
	}
	if e = os.Remove(name); e != nil {
		return false, e
	}
	return verify(created)
}
