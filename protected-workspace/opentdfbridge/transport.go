package opentdfbridge

import (
	"crypto/tls"
	"crypto/x509"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// Preview supports one HTTPS origin for platform and KAS. No ambient proxy,
// redirects, renderer-controlled TLS settings or system trust fallback.
func newSessionHTTP(origin string, roots *x509.CertPool, cert tls.Certificate) (*http.Client, error) {
	u, err := url.Parse(origin)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.Path != "" || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || u.Opaque != "" || origin != "https://"+u.Host || roots == nil || len(cert.Certificate) == 0 || cert.PrivateKey == nil {
		return nil, errors.New("invalid trusted session transport configuration")
	}
	tr := &http.Transport{TLSClientConfig: &tls.Config{MinVersion: tls.VersionTLS12, RootCAs: roots.Clone(), Certificates: []tls.Certificate{cert}}, ForceAttemptHTTP2: true, TLSHandshakeTimeout: 10 * time.Second, ResponseHeaderTimeout: 30 * time.Second, IdleConnTimeout: 30 * time.Second}
	return &http.Client{Transport: &sessionTransport{origin: origin, next: tr}, Timeout: 60 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return errors.New("redirect denied") }}, nil
}

type sessionTransport struct {
	origin string
	next   http.RoundTripper
}

func (t *sessionTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	if r == nil || r.URL == nil || r.URL.Scheme != "https" || r.URL.User != nil || r.URL.Opaque != "" || "https://"+r.URL.Host != t.origin || (r.Host != "" && r.Host != r.URL.Host) {
		return nil, errors.New("session destination denied")
	}
	// SDK's interceptor can otherwise continue after a failed DPoP proof.
	if !strings.HasPrefix(r.Header.Get("Authorization"), "DPoP ") || strings.TrimSpace(strings.TrimPrefix(r.Header.Get("Authorization"), "DPoP ")) == "" || r.Header.Get("DPoP") == "" {
		return nil, errors.New("session authentication missing")
	}
	return t.next.RoundTrip(r)
}
func (t *sessionTransport) CloseIdleConnections() {
	if c, ok := t.next.(interface{ CloseIdleConnections() }); ok {
		c.CloseIdleConnections()
	}
}
