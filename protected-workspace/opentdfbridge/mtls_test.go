package opentdfbridge

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"io"
	"math/big"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func testIdentity(t *testing.T, name string) (tls.Certificate, *x509.Certificate) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	template := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: name}, NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour), KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth}, BasicConstraintsValid: true}
	der, err := x509.CreateCertificate(rand.Reader, template, template, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	leaf, err := x509.ParseCertificate(der)
	if err != nil {
		t.Fatal(err)
	}
	return tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key}, leaf
}

func TestMutualTLSWithIndependentClients(t *testing.T) {
	alice, aliceCert := testIdentity(t, "alice")
	bob, bobCert := testIdentity(t, "bob")
	unknown, _ := testIdentity(t, "unknown")
	allowed := x509.NewCertPool()
	allowed.AddCert(aliceCert)
	allowed.AddCert(bobCert)
	server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, r.TLS.PeerCertificates[0].Subject.CommonName)
	}))
	server.TLS = &tls.Config{ClientAuth: tls.RequireAndVerifyClientCert, ClientCAs: allowed, MinVersion: tls.VersionTLS12}
	server.StartTLS()
	defer server.Close()
	roots := x509.NewCertPool()
	roots.AddCert(server.Certificate())
	for _, tc := range []struct {
		name  string
		cert  tls.Certificate
		roots *x509.CertPool
		ok    bool
	}{{"alice", alice, roots, true}, {"bob", bob, roots, true}, {"unknown", unknown, roots, false}, {"wrong trust", alice, x509.NewCertPool(), false}} {
		t.Run(tc.name, func(t *testing.T) {
			client, err := newSessionHTTP(server.URL, tc.roots, tc.cert)
			if err != nil {
				t.Fatal(err)
			}
			defer client.CloseIdleConnections()
			req, err := http.NewRequest("POST", server.URL, nil)
			if err != nil {
				t.Fatal(err)
			}
			req.Header.Set("Authorization", "DPoP synthetic-token")
			req.Header.Set("DPoP", "synthetic-proof")
			response, err := client.Do(req)
			if !tc.ok {
				if err == nil {
					response.Body.Close()
					t.Fatal("unexpected successful handshake")
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			defer response.Body.Close()
			data, err := io.ReadAll(response.Body)
			if err != nil || string(data) != tc.name {
				t.Fatalf("wrong peer identity: %q %v", data, err)
			}
		})
	}
}
