//go:build linux

package opentdfbridge

// Independent C2-B revision encoding probe. Test-only; not an admitted codec,
// authority, signed manifest, key provider, or migration of legacy revisions.
import (
	"bytes"
	"context"
	"crypto/sha512"
	"encoding/hex"
	"fmt"
	"strings"
	"testing"
)

type fixtureDigest = [48]byte
type fixtureCanonicalRevision struct {
	workspace, object, schema string
	parents                   []fixtureDigest
	ciphertext, policy, label fixtureDigest
	actor, workload           string
	grant                     fixtureDigest
}

func fixtureToken(s string) bool {
	if len(s) < 1 || len(s) > 64 {
		return false
	}
	for _, c := range []byte(s) {
		if !(c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '_' || c == '.' || c == ':' || c == '-') {
			return false
		}
	}
	return true
}

// Only fixed revision fields; no generic decoder or arbitrary guest input.
func fixtureCanonicalBody(r fixtureCanonicalRevision) ([]byte, error) {
	for _, s := range []string{r.workspace, r.object, r.schema, r.actor, r.workload} {
		if !fixtureToken(s) {
			return nil, errRevision
		}
	}
	if len(r.parents) > 2 || len(r.parents) == 2 && r.parents[0] == r.parents[1] {
		return nil, errRevision
	}
	var b []byte
	head := func(major, n byte) {
		if n < 24 {
			b = append(b, major<<5|n)
		} else {
			b = append(b, major<<5|24, n)
		}
	}
	token := func(s string) { head(3, byte(len(s))); b = append(b, s...) }
	digest := func(d fixtureDigest) { head(2, 48); b = append(b, d[:]...) }
	head(4, 12)
	token("FW.REVISION")
	head(0, 1)
	token(r.workspace)
	token(r.object)
	token(r.schema)
	head(4, byte(len(r.parents)))
	for _, p := range r.parents {
		digest(p)
	}
	digest(r.ciphertext)
	digest(r.policy)
	digest(r.label)
	token(r.actor)
	token(r.workload)
	digest(r.grant)
	return b, nil
}

func fixtureRepeat(n byte) (d fixtureDigest) {
	for i := range d {
		d[i] = n
	}
	return
}
func fixtureVectorRevision() fixtureCanonicalRevision {
	return fixtureCanonicalRevision{"w", "o", "issue.v1", []fixtureDigest{fixtureRepeat(1), fixtureRepeat(2)}, fixtureRepeat(3), fixtureRepeat(4), fixtureRepeat(5), "alice", "bento", fixtureRepeat(6)}
}
func TestPublishedPortableCanonicalVector(t *testing.T) {
	// C2-B literal vector, represented losslessly as runs of identical bytes.
	// Forge #1934 document blob de66659df310aa1beeefbbaeba9ddcc1b0dd3a28.
	wantHex := "8c6b46572e5245564953494f4e016177616f6869737375652e7631825830" + strings.Repeat("01", 48) + "5830" + strings.Repeat("02", 48) + "5830" + strings.Repeat("03", 48) + "5830" + strings.Repeat("04", 48) + "5830" + strings.Repeat("05", 48) + "65616c6963656562656e746f5830" + strings.Repeat("06", 48)
	b, e := fixtureCanonicalBody(fixtureVectorRevision())
	if e != nil || hex.EncodeToString(b) != wantHex {
		t.Fatal("C2-B vector mismatch", e)
	}
	const expected = "3cd22e6d817d958e92ac96e3af0dc24065119a0865e7bfb9228de758caf953a83467cea6e5c5fc487717e9ca76ba12b0"
	if len(b) != 340 || fmt.Sprintf("%x", sha512.Sum384(b)) != expected {
		t.Fatal("C2-D2a independent digest mismatch")
	}
	t.Logf("C2-B bytes=%d SHA-384=%x", len(b), sha512.Sum384(b))
}
func TestPublishedPortableCanonicalBinding(t *testing.T) {
	baseline, _ := fixtureCanonicalBody(fixtureVectorRevision())
	for _, tc := range []struct {
		name   string
		mutate func(*fixtureCanonicalRevision)
	}{
		{"workspace", func(r *fixtureCanonicalRevision) { r.workspace = "other" }},
		{"object", func(r *fixtureCanonicalRevision) { r.object = "other" }},
		{"schema", func(r *fixtureCanonicalRevision) { r.schema = "other" }},
		{"ordered parents", func(r *fixtureCanonicalRevision) { r.parents[0], r.parents[1] = r.parents[1], r.parents[0] }},
		{"ciphertext", func(r *fixtureCanonicalRevision) { r.ciphertext[0] ^= 1 }},
		{"policy", func(r *fixtureCanonicalRevision) { r.policy[0] ^= 1 }},
		{"label", func(r *fixtureCanonicalRevision) { r.label[0] ^= 1 }},
		{"actor", func(r *fixtureCanonicalRevision) { r.actor = "bob" }},
		{"workload", func(r *fixtureCanonicalRevision) { r.workload = "other" }},
		{"grant", func(r *fixtureCanonicalRevision) { r.grant[0] ^= 1 }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := fixtureVectorRevision()
			tc.mutate(&r)
			b, e := fixtureCanonicalBody(r)
			if e != nil || bytes.Equal(b, baseline) || sha512.Sum384(b) == sha512.Sum384(baseline) {
				t.Fatal("field not bound", e)
			}
		})
	}
}
func TestPublishedPortableCanonicalLimits(t *testing.T) {
	for _, s := range []string{"", strings.Repeat("x", 65), "non ascii", "x/y", "\x00", "é"} {
		r := fixtureVectorRevision()
		r.actor = s
		if b, e := fixtureCanonicalBody(r); e == nil || b != nil {
			t.Fatal("invalid token", s)
		}
	}
	for _, n := range []int{1, 23, 24, 64} {
		r := fixtureVectorRevision()
		r.workspace = strings.Repeat("w", n)
		b, e := fixtureCanonicalBody(r)
		if e != nil {
			t.Fatal(e)
		}
		prefix := []byte{byte(0x60 + n)}
		if n >= 24 {
			prefix = []byte{0x78, byte(n)}
		}
		if !bytes.Equal(b[14:14+len(prefix)], prefix) {
			t.Fatal("nonminimal token length", n, b[:16])
		}
	}
	for _, p := range [][]fixtureDigest{{fixtureRepeat(1), fixtureRepeat(1)}, {fixtureRepeat(1), fixtureRepeat(2), fixtureRepeat(3)}} {
		r := fixtureVectorRevision()
		r.parents = p
		if b, e := fixtureCanonicalBody(r); e == nil || b != nil {
			t.Fatal("invalid parents")
		}
	}
	for _, n := range []int{0, 1, 2} {
		r := fixtureVectorRevision()
		r.parents = r.parents[:n]
		if _, e := fixtureCanonicalBody(r); e != nil {
			t.Fatal(e)
		}
	}
}

// Test handoff from real synthetic store through the closure. The deliberately
// invented authority fields below are permitted ONLY in this fixture. This is
// not a conversion of the existing ciphertext into qualified Forge objects.
func TestPublishedPortableCanonicalSourceHandoff(t *testing.T) {
	ctx := context.Background()
	src := closureFixture(t)
	plan, e := freezePortableClosure(ctx, src)
	if e != nil {
		t.Fatal(e)
	}
	payloads := closurePayloads(src)
	if e = plan.verifyPayloads(ctx, payloads); e != nil {
		t.Fatal(e)
	}
	var parent fixtureDigest
	seen := map[fixtureDigest]bool{}
	for i, ref := range plan.refs {
		r := fixtureCanonicalRevision{workspace: plan.workspace, object: "synthetic-document", schema: "bento.type.fixture.v1", ciphertext: ref.digest, policy: fixtureRepeat(4), label: fixtureRepeat(5), actor: "synthetic-actor", workload: "bento", grant: fixtureRepeat(6)}
		if i > 0 {
			r.parents = []fixtureDigest{parent}
		}
		body, e := fixtureCanonicalBody(r)
		if e != nil {
			t.Fatal(e)
		}
		canonicalID := sha512.Sum384(body)
		if canonicalID == ref.digest || seen[canonicalID] {
			t.Fatal("revision/ciphertext identity conflated")
		}
		seen[canonicalID] = true
		if i > 0 {
			r.parents = []fixtureDigest{ref.digest}
			changed, e := fixtureCanonicalBody(r)
			if e != nil || sha512.Sum384(changed) == canonicalID {
				t.Fatal("wrong parent not distinguished")
			}
		}
		parent = canonicalID
	}
	if len(seen) != len(plan.refs) {
		t.Fatal("incomplete fixture mapping")
	}
}
