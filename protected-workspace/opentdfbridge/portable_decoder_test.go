//go:build linux

package opentdfbridge

// Independent fixed-record C2-B decoder probe. Test-only, not a qualified
// shared codec, signed-record verifier, authority or portable import path.
import (
	"bytes"
	"crypto/sha512"
	"fmt"
	"testing"
)

func fixtureDecodeRevision(raw []byte) (fixtureCanonicalRevision, error) {
	var r fixtureCanonicalRevision
	bad := func() (fixtureCanonicalRevision, error) { return fixtureCanonicalRevision{}, errRevision }
	if len(raw) == 0 || len(raw) > 16384 {
		return bad()
	}
	pos := 0
	// All revision fields have lengths <=64; longer CBOR arguments cannot be
	// valid here, even if minimal. Reject before allocating or slicing.
	head := func(major byte) (int, bool) {
		if pos >= len(raw) {
			return 0, false
		}
		h := raw[pos]
		pos++
		if h>>5 != major {
			return 0, false
		}
		n := int(h & 31)
		if n < 24 {
			return n, true
		}
		if n != 24 || pos >= len(raw) {
			return 0, false
		}
		n = int(raw[pos])
		pos++
		return n, n >= 24
	}
	take := func(n int) ([]byte, bool) {
		if n < 0 || n > len(raw)-pos {
			return nil, false
		}
		b := raw[pos : pos+n]
		pos += n
		return b, true
	}
	token := func() (string, bool) {
		n, ok := head(3)
		if !ok || n < 1 || n > 64 {
			return "", false
		}
		b, ok := take(n)
		if !ok {
			return "", false
		}
		s := string(b)
		return s, fixtureToken(s)
	}
	digest := func() (fixtureDigest, bool) {
		var d fixtureDigest
		n, ok := head(2)
		if !ok || n != len(d) {
			return d, false
		}
		b, ok := take(n)
		if !ok {
			return d, false
		}
		copy(d[:], b)
		return d, true
	}
	n, ok := head(4)
	if !ok || n != 12 {
		return bad()
	}
	domain, ok := token()
	if !ok || domain != "FW.REVISION" {
		return bad()
	}
	n, ok = head(0)
	if !ok || n != 1 {
		return bad()
	}
	for _, p := range []*string{&r.workspace, &r.object, &r.schema} {
		*p, ok = token()
		if !ok {
			return bad()
		}
	}
	n, ok = head(4)
	if !ok || n > 2 {
		return bad()
	}
	for i := 0; i < n; i++ {
		d, ok := digest()
		if !ok {
			return bad()
		}
		r.parents = append(r.parents, d)
	}
	if n == 2 && r.parents[0] == r.parents[1] {
		return bad()
	}
	for _, p := range []*fixtureDigest{&r.ciphertext, &r.policy, &r.label} {
		*p, ok = digest()
		if !ok {
			return bad()
		}
	}
	for _, p := range []*string{&r.actor, &r.workload} {
		*p, ok = token()
		if !ok {
			return bad()
		}
	}
	r.grant, ok = digest()
	if !ok || pos != len(raw) {
		return bad()
	}
	canonical, e := fixtureCanonicalBody(r)
	if e != nil || !bytes.Equal(canonical, raw) {
		return bad()
	}
	return r, nil
}

func TestPublishedPortableDecoderRoundTrip(t *testing.T) {
	for _, n := range []int{0, 1, 2} {
		r := fixtureVectorRevision()
		r.parents = r.parents[:n]
		b, e := fixtureCanonicalBody(r)
		if e != nil {
			t.Fatal(e)
		}
		got, e := fixtureDecodeRevision(b)
		if e != nil {
			t.Fatal(e)
		}
		again, e := fixtureCanonicalBody(got)
		if e != nil || !bytes.Equal(b, again) {
			t.Fatal("round trip")
		}
		b[0] ^= 1
		after, e := fixtureCanonicalBody(got)
		if e != nil || !bytes.Equal(again, after) {
			t.Fatal("decoded data aliases input")
		}
	}
}

func TestPublishedPortableDecoderCorpus(t *testing.T) {
	base, e := fixtureCanonicalBody(fixtureVectorRevision())
	if e != nil {
		t.Fatal(e)
	}
	decisions := make([]byte, 0, 3061)
	accepted := 0
	bound := 0
	trustedDigest := sha512.Sum384(base)
	check := func(b []byte) {
		r, e := fixtureDecodeRevision(b)
		if e != nil {
			decisions = append(decisions, 0)
			return
		}
		out, e := fixtureCanonicalBody(r)
		if e != nil || !bytes.Equal(out, b) {
			t.Fatal("accepted noncanonical bytes")
		}
		accepted++
		if sha512.Sum384(b) == trustedDigest {
			bound++
		}
		decisions = append(decisions, 1)
	}
	check(base)
	for n := 0; n < len(base); n++ {
		check(base[:n])
	}
	for i := range base {
		for bit := 0; bit < 8; bit++ {
			b := bytes.Clone(base)
			b[i] ^= byte(1 << bit)
			check(b)
		}
	}
	t.Logf("corpus=%d accepted=%d denied=%d decision SHA-384=%x", len(decisions), accepted, len(decisions)-accepted, sha512.Sum384(decisions))
	if bound != 1 {
		t.Fatal("altered record matched trusted original digest", bound)
	}
	// Expected decision fingerprint from independent pinned Forge C2-B codec.
	const want = "cd1350398486a27d923ce34d01ab94380fa3116877865cc058b1bfa8b5b26c3342b621b93cd86c39b608239553460b5e"
	if fmt.Sprintf("%x", sha512.Sum384(decisions)) != want {
		t.Fatal("decoder parity mismatch")
	}
}

func TestPublishedPortableDecoderMalformed(t *testing.T) {
	base, e := fixtureCanonicalBody(fixtureVectorRevision())
	if e != nil {
		t.Fatal(e)
	}
	replace := func(at, n int, part ...byte) []byte {
		b := append([]byte{}, base[:at]...)
		b = append(b, part...)
		return append(b, base[at+n:]...)
	}
	for _, tc := range []struct {
		name string
		b    []byte
	}{
		{"trailing bytes", append(bytes.Clone(base), 0)},
		{"nonminimal array length", replace(0, 1, 0x98, 12)},
		{"indefinite array", replace(0, 1, 0x9f)},
		{"map", replace(0, 1, 0xac)},
		{"tag", append([]byte{0xc0}, base...)},
		{"unknown version", replace(13, 1, 2)},
		{"nonminimal version", replace(13, 1, 0x18, 1)},
		{"negative version", replace(13, 1, 0x20)},
		{"float version", replace(13, 1, 0xf9, 0x3c, 0)},
		{"unknown domain", replace(2, 1, 'X')},
		{"nonminimal token length", replace(14, 1, 0x78, 1)},
		{"invalid token", replace(15, 1, 0xff)},
		{"indefinite token", replace(14, 1, 0x7f)},
		{"oversized declared token", replace(14, 1, 0x7a, 0xff, 0xff, 0xff, 0xff)},
		{"extra parent", replace(27, 1, 0x83)},
		{"nonminimal digest length", replace(28, 2, 0x59, 0, 48)},
		{"short digest", replace(29, 1, 47)},
		{"oversized record", make([]byte, 16385)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if _, e := fixtureDecodeRevision(tc.b); e == nil {
				t.Fatal("accepted malformed record")
			}
		})
	}
	// A structurally valid duplicate-parent record must also be rejected.
	duplicate := bytes.Clone(base)
	copy(duplicate[80:128], duplicate[30:78])
	if _, e := fixtureDecodeRevision(duplicate); e == nil {
		t.Fatal("accepted duplicate parent")
	}
}
