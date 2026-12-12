//go:build linux

package opentdfbridge

import (
	"encoding/binary"
	"encoding/json"
	"io"
	"regexp"
)

// Chromium native messaging uses native-endian uint32 lengths. This
// adapter is for the trusted native host, not an authentication boundary.
const chromiumReplyLimit = 1024*1024 - 4096

var extensionOrigin = regexp.MustCompile(`^chrome-extension://[a-p]{32}/$`)

func chromiumOrigin(expected string, args []string) bool {
	return extensionOrigin.MatchString(expected) && len(args) == 1 && args[0] == expected
}
func chromiumRead(r io.Reader) ([]byte, error) {
	var n uint32
	if e := binary.Read(r, binary.NativeEndian, &n); e != nil {
		return nil, e
	}
	if n == 0 || n > graphicalRequestLimit {
		return nil, errChannel
	}
	b := make([]byte, n)
	if _, e := io.ReadFull(r, b); e != nil {
		clear(b)
		return nil, e
	}
	return b, nil
}
func chromiumWrite(w io.Writer, b []byte) error {
	if len(b) == 0 || len(b) > chromiumReplyLimit || !json.Valid(b) {
		return errChannel
	}
	if e := binary.Write(w, binary.NativeEndian, uint32(len(b))); e != nil {
		return e
	}
	n, e := w.Write(b)
	if e == nil && n != len(b) {
		return io.ErrShortWrite
	}
	return e
}

// No production process bootstrap here: caller must supply a pre-bound
// bridge and verified installed origin. EOF or malformed data is terminal.
// Caller owns input lifetime and must unblock reads when revoking admission.
func serveChromiumMessaging(b *GraphicalBridge, expected string, args []string, in io.Reader, out io.Writer) error {
	if b == nil {
		return errPermission
	}
	defer b.Close()
	if !chromiumOrigin(expected, args) {
		return errPermission
	}
	for {
		raw, e := chromiumRead(in)
		if e == io.EOF {
			return nil
		}
		if e != nil {
			return e
		}
		reply, e := b.Exchange(raw)
		clear(raw)
		if e != nil {
			return e
		}
		e = chromiumWrite(out, reply)
		clear(reply)
		if e != nil {
			return e
		}
		select {
		case <-b.Done():
			return nil
		default:
		}
	}
}
