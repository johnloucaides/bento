package opentdfbridge

import (
	"crypto/tls"
	"crypto/x509"
	"net/http"
	"testing"
)

type fakeRoundTrip func(*http.Request) (*http.Response, error)

func (f fakeRoundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
func TestSessionTransportGate(t *testing.T) {
	for _, tc := range []struct {
		url, host, auth, proof string
		ok                     bool
	}{
		{"https://opentdf.lan/kas", "", "DPoP token", "proof", true},
		{"http://opentdf.lan/kas", "", "DPoP token", "proof", false},
		{"https://foreign.lan/kas", "", "DPoP token", "proof", false},
		{"https://opentdf.lan:444/kas", "", "DPoP token", "proof", false},
		{"https://opentdf.lan/kas", "foreign.lan", "DPoP token", "proof", false},
		{"https://user@opentdf.lan/kas", "", "DPoP token", "proof", false},
		{"https://opentdf.lan/kas", "", "Bearer token", "proof", false},
		{"https://opentdf.lan/kas", "", "DPoP token", "", false},
		{"https://opentdf.lan/kas", "", "DPoP ", "proof", false},
	} {
		called := false
		tr := &sessionTransport{origin: "https://opentdf.lan", next: fakeRoundTrip(func(*http.Request) (*http.Response, error) {
			called = true
			return &http.Response{StatusCode: 200}, nil
		})}
		r, err := http.NewRequest("POST", tc.url, nil)
		if err != nil {
			t.Fatal(err)
		}
		r.Host = tc.host
		r.Header.Set("Authorization", tc.auth)
		r.Header.Set("DPoP", tc.proof)
		_, err = tr.RoundTrip(r)
		if (err == nil) != tc.ok || called != tc.ok {
			t.Fatalf("gate mismatch for %s %s: %v", tc.url, tc.host, err)
		}
	}
}
func TestSessionTransportConfiguration(t *testing.T) {
	roots := x509.NewCertPool()
	cert := tls.Certificate{Certificate: [][]byte{{1}}, PrivateKey: struct{}{}}
	for _, origin := range []string{"http://opentdf.lan", "https://opentdf.lan/path", "https://opentdf.lan?", "https://user@opentdf.lan", "https://opentdf.lan#fragment"} {
		if _, err := newSessionHTTP(origin, roots, cert); err == nil {
			t.Fatalf("accepted %s", origin)
		}
	}
	if _, err := newSessionHTTP("https://opentdf.lan", nil, cert); err == nil {
		t.Fatal("accepted absent roots")
	}
	if _, err := newSessionHTTP("https://opentdf.lan", roots, tls.Certificate{}); err == nil {
		t.Fatal("accepted absent certificate")
	}
	c, err := newSessionHTTP("https://opentdf.lan", roots, cert)
	if err != nil {
		t.Fatal(err)
	}
	tr := c.Transport.(*sessionTransport).next.(*http.Transport)
	if tr.Proxy != nil || tr.TLSClientConfig.InsecureSkipVerify || tr.TLSClientConfig.MinVersion < tls.VersionTLS12 {
		t.Fatal("weak transport")
	}
	if c.CheckRedirect(nil, nil) == nil {
		t.Fatal("redirect allowed")
	}
}
