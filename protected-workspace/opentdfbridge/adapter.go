// Experimental host-only integration. Never import this into the renderer.
package opentdfbridge

import (
	"bytes"
	"context"
	"errors"
	"io"

	"github.com/opentdf/platform/sdk"
)

const MaxPayload = 256 * 1024 * 1024
const maxTDF = MaxPayload + 16*1024*1024

// Sanitized classification for host qualification; never return raw SDK errors.
// KAS audit evidence is still needed to distinguish entitlement denial from
// other server-side permission failures.
var errKASDenied = errors.New("OpenTDF KAS permission denied")

// Adapter holds policy from the trusted host, not the document. The SDK must
// already be configured for a verified user's session with strict TLS and
// network confinement. This constructor does NOT authenticate the user.
// No privileged console credentials or plaintext fallback.
type Adapter struct {
	client *sdk.SDK
	kas    string
	attrs  []string
 subject string
 active func() bool
}

func newAdapter(client *sdk.SDK, kas string, attrs []string) (*Adapter, error) {
	if client == nil {
		return nil, errors.New("user SDK unavailable")
	}
	if err := validatePolicy(kas, attrs, true, []string{kas}, attrs); err != nil {
		return nil, err
	}
	return &Adapter{client: client, kas: kas, attrs: append([]string(nil), attrs...)}, nil
}

type boundedBuffer struct {
	buffer bytes.Buffer
	limit int
}

func (b *boundedBuffer) Write(p []byte) (int, error) {
	if len(p) > b.limit-b.buffer.Len() {
		return 0, errors.New("payload exceeds preview limit")
	}
	return b.buffer.Write(p)
}

// check loads the manifest locally. No KAS request is permitted until the
// expected endpoint and exact attribute set have been checked.
func (a *Adapter) check(tdf []byte) (*sdk.Reader, error) {
	if len(tdf) == 0 || len(tdf) > maxTDF {
		return nil, errors.New("invalid TDF size")
	}
	r, err := a.client.LoadTDF(bytes.NewReader(tdf), sdk.WithKasAllowlist([]string{a.kas}))
	if err != nil {
		return nil, errors.New("invalid TDF")
	}
	m := r.Manifest()
	kas := make([]string, 0, len(m.KeyAccessObjs))
	for _, entry := range m.KeyAccessObjs {
		kas = append(kas, entry.KasURL)
	}
	attrs, err := r.DataAttributes()
	if err != nil {
		return nil, errors.New("invalid TDF attributes")
	}
	if err := validatePolicy(a.kas, a.attrs, m.Payload.IsEncrypted, kas, attrs); err != nil {
		return nil, err
	}
	return r, nil
}

// Seal creates a complete TDF in memory. Only its returned bytes are candidates
// for persistence. The caller must authorize the operation and atomically
// bind the TDF to the workspace/revision, and must not log plaintext.
func (a *Adapter) Seal(ctx context.Context, plain []byte) ([]byte, error) {
    if a == nil || a.active == nil || !a.active() { return nil, errAdmission }
	if len(plain) == 0 || len(plain) > MaxPayload {
		return nil, errors.New("invalid workspace size")
	}
	var out = boundedBuffer{limit: maxTDF}
	_, err := a.client.CreateTDFContext(ctx, &out, bytes.NewReader(plain),
		sdk.WithDataAttributes(a.attrs...), sdk.WithMimeType("application/octet-stream"))
	if err != nil {
		return nil, errors.New("OpenTDF encryption failed")
	}
	if _, err := a.check(out.buffer.Bytes()); err != nil {
		return nil, err
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if !a.active() { return nil, errAdmission }
    return out.buffer.Bytes(), nil
}

// Open checks the pinned policy, invokes real SDK initialization/rewrap and
// decrypts the full payload before returning any bytes. Partial results are
// never returned. Do not persist the returned plaintext.
func (a *Adapter) Open(ctx context.Context, tdf []byte) ([]byte, error) {
    if a == nil || a.active == nil || !a.active() { return nil, errAdmission }
	if len(tdf) == 0 || len(tdf) > maxTDF {
		return nil, errors.New("invalid TDF size")
	}
	snapshot := bytes.Clone(tdf)
	r, err := a.check(snapshot)
	if err != nil {
		return nil, err
	}
	if err := r.Init(ctx); err != nil {
        if errors.Is(err, sdk.ErrRewrapForbidden) { return nil, errKASDenied }
		return nil, errors.New("OpenTDF authorization or rewrap failed")
	}
	out := boundedBuffer{limit: MaxPayload}
	// Only expose the bounded Write method, not bytes.Buffer's ReadFrom.
	if _, err := io.Copy(&out, r); err != nil {
		clear(out.buffer.Bytes())
		return nil, errors.New("OpenTDF decryption failed")
	}
	if ctx.Err() != nil || out.buffer.Len() == 0 || !a.active() {
		clear(out.buffer.Bytes())
		return nil, errors.New("invalid or cancelled workspace")
	}
	return out.buffer.Bytes(), nil
}
