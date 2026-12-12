package opentdfbridge

import (
 "bytes"
 "crypto"
 "crypto/rsa"
 "crypto/sha256"
 "crypto/tls"
 "crypto/x509"
 "encoding/base64"
 "encoding/json"
 "errors"
 "io"
 "math/big"
 "strings"
 "time"
)

// AdmissionPolicy is trusted host configuration, not data from a workspace.
// Keys and certificate registrations must come from authenticated administration.
// Active must consult authoritative session/revocation state and fail closed.
type AdmissionPolicy struct {
 Issuer, Audience, ClientID string
 SigningKeys map[string]*rsa.PublicKey
 ClientRoots *x509.CertPool
 SubjectCertificates map[string][32]byte
 Active func(subject string) bool
}

type admittedIdentity struct { subject string; expires time.Time }
var errAdmission = errors.New("user session admission denied")
var b64 = base64.RawURLEncoding.Strict()

// Reject ambiguous JSON (including duplicate names in nested objects).
func uniqueJSON(data []byte) bool {
 d:=json.NewDecoder(bytes.NewReader(data)); d.UseNumber()
 var walk func(int) bool
 walk=func(depth int) bool {
  if depth>16 { return false }; t,e:=d.Token(); if e!=nil {return false}
  switch t {
  case json.Delim('{'):
   seen:=map[string]bool{}; for d.More(){ k,e:=d.Token(); s,ok:=k.(string); if e!=nil||!ok||seen[strings.ToLower(s)]{return false};seen[strings.ToLower(s)]=true;if !walk(depth+1){return false} }; t,e=d.Token();return e==nil&&t==json.Delim('}')
  case json.Delim('['):
   for d.More(){if !walk(depth+1){return false}};t,e=d.Token();return e==nil&&t==json.Delim(']')
  default: return true
  }
 }; if !walk(0){return false}; _,e:=d.Token();return e==io.EOF
}

// RFC 7638 RSA JWK thumbprint. No private material enters the digest.
func rsaThumbprint(k *rsa.PublicKey) string {
 e:=big.NewInt(int64(k.E)).Bytes()
 canonical:=`{"e":"`+b64.EncodeToString(e)+`","kty":"RSA","n":"`+b64.EncodeToString(k.N.Bytes())+`"}`
 h:=sha256.Sum256([]byte(canonical));return b64.EncodeToString(h[:])
}

func verifyAdmission(p AdmissionPolicy, token string, cert tls.Certificate, dpop *rsa.PrivateKey, now time.Time) (admittedIdentity,error) {
 deny:=func()(admittedIdentity,error){return admittedIdentity{},errAdmission}
 if p.Issuer==""||p.Audience==""||p.ClientID==""||p.ClientRoots==nil||p.Active==nil||len(token)>32768||len(cert.Certificate)==0||dpop==nil||dpop.N==nil||dpop.N.BitLen()<2048||dpop.Validate()!=nil{return deny()}
 parts:=strings.Split(token,".");if len(parts)!=3{return deny()}
 header,e:=b64.DecodeString(parts[0]);if e!=nil||!uniqueJSON(header){return deny()}
 var h map[string]json.RawMessage;if json.Unmarshal(header,&h)!=nil{return deny()}
 // Only the narrow pinned RS256 profile. No key URLs or critical extensions.
 for k:=range h{if k!="alg"&&k!="kid"&&k!="typ"{return deny()}}
 var alg,kid string;if json.Unmarshal(h["alg"],&alg)!=nil||alg!="RS256"||json.Unmarshal(h["kid"],&kid)!=nil||kid==""{return deny()}
 key:=p.SigningKeys[kid];if key==nil||key.N==nil||key.N.BitLen()<2048{return deny()}
 sig,e:=b64.DecodeString(parts[2]);if e!=nil{return deny()};digest:=sha256.Sum256([]byte(parts[0]+"."+parts[1]));if rsa.VerifyPKCS1v15(key,crypto.SHA256,digest[:],sig)!=nil{return deny()}
 payload,e:=b64.DecodeString(parts[1]);if e!=nil||!uniqueJSON(payload){return deny()}
 var raw map[string]json.RawMessage;if json.Unmarshal(payload,&raw)!=nil{return deny()};for _,name:=range []string{"iss","sub","aud","azp","typ","exp","iat","cnf"}{if _,ok:=raw[name];!ok{return deny()}};var binding map[string]json.RawMessage;if json.Unmarshal(raw["cnf"],&binding)!=nil||len(binding)!=1||binding["jkt"]==nil{return deny()}
 var c struct { Iss string `json:"iss"`; Sub string `json:"sub"`; Aud json.RawMessage `json:"aud"`; Azp string `json:"azp"`; Typ string `json:"typ"`; Exp int64 `json:"exp"`; Iat int64 `json:"iat"`; Nbf int64 `json:"nbf"`; Cnf struct { Jkt string `json:"jkt"` } `json:"cnf"` }
 if json.Unmarshal(payload,&c)!=nil||c.Iss!=p.Issuer||c.Sub==""||c.Azp!=p.ClientID||(c.Typ!="Bearer"&&c.Typ!="DPoP")||c.Iat<=0||c.Iat>now.Unix()||c.Exp<=now.Add(15*time.Second).Unix()||c.Exp-c.Iat>300||c.Exp<=c.Iat||c.Nbf>now.Unix()||c.Cnf.Jkt!=rsaThumbprint(&dpop.PublicKey){return deny()}
 var aud string;var audiences []string;if json.Unmarshal(c.Aud,&aud)==nil{audiences=[]string{aud}}else if json.Unmarshal(c.Aud,&audiences)!=nil{return deny()};matched:=false;for _,a:=range audiences{if a==p.Audience{matched=true}};if !matched{return deny()}
 leaf,e:=x509.ParseCertificate(cert.Certificate[0]);if e!=nil{return deny()};inter:=x509.NewCertPool();for _,der:=range cert.Certificate[1:]{x,e:=x509.ParseCertificate(der);if e!=nil{return deny()};inter.AddCert(x)}
 if _,e=leaf.Verify(x509.VerifyOptions{Roots:p.ClientRoots,Intermediates:inter,CurrentTime:now,KeyUsages:[]x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth}});e!=nil{return deny()}
 registered,ok:=p.SubjectCertificates[c.Sub];if !ok||registered!=sha256.Sum256(leaf.Raw){return deny()}
 signer,ok:=cert.PrivateKey.(crypto.Signer);if !ok{return deny()};pub,e:=x509.MarshalPKIXPublicKey(signer.Public());if e!=nil||!bytes.Equal(pub,leaf.RawSubjectPublicKeyInfo){return deny()}
 if !p.Active(c.Sub){return deny()};return admittedIdentity{c.Sub,time.Unix(c.Exp,0)},nil
}
