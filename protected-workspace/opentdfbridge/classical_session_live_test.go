//go:build linux && opentdf_live

// Classical SDK session implementation for disposable synthetic live tests ONLY.
// Excluded from every non-test Go build, including builds with opentdf_live.
// This is not the PQ-only Forge workspace admission path.
package opentdfbridge

import (
	"crypto/rsa"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"io"
	"log/slog"
	"net/url"
	"sync"
	"time"

	"connectrpc.com/connect"
	"github.com/opentdf/platform/lib/ocrypto"
	"github.com/opentdf/platform/sdk"
	"github.com/opentdf/platform/sdk/auth"
	"golang.org/x/oauth2"
)

// Trusted Forge session configuration. Never accept from the renderer.
// Admission verifies a narrow pinned signed-token profile; Forge must provision
// the trust policy and authoritative revocation callback. KAS decides entitlement.
// No refresh or service fallback.
type classicalQualificationSession struct {
	Origin, KAS, Issuer string
	Attributes []string
	Roots *x509.CertPool
	Certificate tls.Certificate
	AccessToken string
	Admission AdmissionPolicy
	DPoPKey *rsa.PrivateKey
}

type sessionToken struct {
	mu sync.Mutex
	token string
	expires time.Time
 active func() bool
}

func (s *sessionToken) Token() (*oauth2.Token, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.token == "" || s.active == nil || !s.active() || !time.Now().Add(15*time.Second).Before(s.expires) {
		return nil, errors.New("session credential unavailable")
	}
	return &oauth2.Token{AccessToken:s.token, TokenType:"DPoP", Expiry:s.expires}, nil
}

func (s *sessionToken) revoke() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.token = ""
}

// newClassicalQualificationAdapter creates a fresh SDK per authenticated session. v0.27.0's
// WithTLSCredentials only configures certificate exchange; custom core
// connection must explicitly carry the TLS client AND the auth interceptor.
// The same DPoP key and token source are used for RPC and KAS request signing.
func newClassicalQualificationAdapter(cfg classicalQualificationSession) (*Adapter, func(), error) {
	kasURL, err := url.Parse(cfg.KAS)
	if err != nil || kasURL.Scheme != "https" || "https://"+kasURL.Host != cfg.Origin {
		return nil,nil,errors.New("KAS must share trusted platform origin")
	}
	issuer, err := url.Parse(cfg.Issuer)
	if err != nil || issuer.Scheme != "https" || issuer.Hostname() == "" || issuer.User != nil || issuer.RawQuery != "" || issuer.Fragment != "" {
		return nil,nil,errors.New("invalid trusted issuer")
	}
	if err := validatePolicy(cfg.KAS,cfg.Attributes,true,[]string{cfg.KAS},cfg.Attributes); err != nil {
		return nil,nil,err
	}
	if cfg.Issuer != cfg.Admission.Issuer { return nil,nil,errAdmission }
 identity,err := verifyAdmission(cfg.Admission,cfg.AccessToken,cfg.Certificate,cfg.DPoPKey,time.Now())
 if err != nil { return nil,nil,err }
 leaf,err := x509.ParseCertificate(cfg.Certificate.Certificate[0])
 if err != nil { return nil,nil,errAdmission }
 if leaf.NotAfter.Before(identity.expires) { identity.expires=leaf.NotAfter }
 if !time.Now().Add(15*time.Second).Before(identity.expires) { return nil,nil,errAdmission }
	client, err := newSessionHTTP(cfg.Origin,cfg.Roots,cfg.Certificate)
	if err != nil { return nil,nil,err }
	active := cfg.Admission.Active
 tokens := &sessionToken{token:cfg.AccessToken,expires:identity.expires,active:func()bool{return active(identity.subject)}}
	key := ocrypto.FromRSA(cfg.DPoPKey)
	source, err := sdk.NewOAuthAccessTokenSource(tokens,nil,&key)
	if err != nil { tokens.revoke();client.CloseIdleConnections();return nil,nil,errors.New("session token setup failed") }
	interceptor := auth.NewTokenAddingInterceptorWithClient(source,client)
	core := &sdk.ConnectRPCConnection{Client:client,Endpoint:cfg.Origin,Options:[]connect.ClientOption{connect.WithInterceptors(interceptor.AddCredentialsConnect())}}
	// Pin configuration instead of contacting untrusted discovery endpoints.
	// SDK has no refresh path here; issuer is an already verified config value.
	s,err := sdk.New(cfg.Origin,sdk.WithCustomCoreConnection(core),
		sdk.WithOAuthAccessTokenSource(tokens),sdk.WithSessionSignerRSA(cfg.DPoPKey),
		sdk.WithPlatformConfiguration(sdk.PlatformConfiguration{"platform_issuer":cfg.Issuer}),
		sdk.WithLogger(slog.New(slog.NewTextHandler(io.Discard,nil))))
	if err != nil { tokens.revoke();client.CloseIdleConnections();return nil,nil,errors.New("user SDK setup failed") }
	closeSession := func(){tokens.revoke();client.CloseIdleConnections();_ = s.Close()}
	a,err := newAdapter(s,cfg.KAS,cfg.Attributes)
	if err != nil { closeSession();return nil,nil,err }
	a.subject=identity.subject
 a.active=func()bool{_,err:=tokens.Token();return err==nil}
 return a,closeSession,nil
}
