package opentdfbridge

import (
	"errors"
	"net/url"
	"strings"
)

// validatePolicy compares untrusted manifest fields to trusted broker config.
// This is a precondition only, not cryptographic verification or authorization.
func validatePolicy(expectedKAS string, expected []string, encrypted bool, kas, attrs []string) error {
	u, err := url.Parse(expectedKAS)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" ||
		u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return errors.New("invalid trusted KAS")
	}
	if !encrypted || len(kas) == 0 || len(expected) == 0 || len(attrs) != len(expected) {
		return errors.New("invalid protected policy")
	}
	for _, k := range kas {
		if k != expectedKAS {
			return errors.New("unexpected KAS")
		}
	}
	set := make(map[string]bool, len(expected))
	for _, a := range expected {
		parsed, err := url.Parse(a)
		if err != nil || parsed.Scheme != "https" || parsed.Hostname() == "" ||
			parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" ||
			!strings.Contains(parsed.Path, "/attr/") || !strings.Contains(parsed.Path, "/value/") ||
			set[a] {
			return errors.New("invalid trusted attribute")
		}
		set[a] = true
	}
	for _, a := range attrs {
		if !set[a] {
			return errors.New("unexpected policy attribute")
		}
		delete(set, a)
	}
	return nil
}
