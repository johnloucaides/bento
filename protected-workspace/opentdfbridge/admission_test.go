package opentdfbridge

import (
 "crypto"
 "crypto/rand"
 "crypto/rsa"
 "crypto/sha256"
 "crypto/tls"
 "crypto/x509"
 "crypto/x509/pkix"
 "encoding/json"
 "math/big"
 "testing"
 "time"
)

func TestAdmission(t *testing.T){
 now:=time.Now().Truncate(time.Second)
 gen:=func()*rsa.PrivateKey{k,e:=rsa.GenerateKey(rand.Reader,2048);if e!=nil{t.Fatal(e)};return k}
 issuer,dpop,other:=gen(),gen(),gen()
 certFor:=func(k *rsa.PrivateKey,name string)(tls.Certificate,*x509.Certificate){
  template:=&x509.Certificate{SerialNumber:big.NewInt(1),Subject:pkix.Name{CommonName:name},NotBefore:now.Add(-time.Hour),NotAfter:now.Add(time.Hour),KeyUsage:x509.KeyUsageDigitalSignature,ExtKeyUsage:[]x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth},BasicConstraintsValid:true}
  der,e:=x509.CreateCertificate(rand.Reader,template,template,&k.PublicKey,k);if e!=nil{t.Fatal(e)};leaf,e:=x509.ParseCertificate(der);if e!=nil{t.Fatal(e)};return tls.Certificate{Certificate:[][]byte{der},PrivateKey:k},leaf
 }
 cert,leaf:=certFor(dpop,"alice");bob,bobLeaf:=certFor(other,"bob");roots:=x509.NewCertPool();roots.AddCert(leaf);roots.AddCert(bobLeaf)
 active:=true;p:=AdmissionPolicy{Issuer:"https://sso.lan/realms/forge",Audience:"opentdf",ClientID:"bento",SigningKeys:map[string]*rsa.PublicKey{"issuer":&issuer.PublicKey},ClientRoots:roots,SubjectCertificates:map[string][32]byte{"alice":sha256.Sum256(leaf.Raw),"bob":sha256.Sum256(bobLeaf.Raw)},Active:func(string)bool{return active}}
 claims:=func()map[string]any{return map[string]any{"iss":p.Issuer,"sub":"alice","aud":[]string{"opentdf"},"azp":"bento","typ":"DPoP","iat":now.Unix(),"exp":now.Add(time.Minute).Unix(),"cnf":map[string]any{"jkt":rsaThumbprint(&dpop.PublicKey)}}}
 sign:=func(header,payload []byte,key *rsa.PrivateKey)string{ s:=b64.EncodeToString(header)+"."+b64.EncodeToString(payload);h:=sha256.Sum256([]byte(s));sig,e:=rsa.SignPKCS1v15(rand.Reader,key,crypto.SHA256,h[:]);if e!=nil{t.Fatal(e)};return s+"."+b64.EncodeToString(sig)}
 hdr:=[]byte(`{"alg":"RS256","kid":"issuer","typ":"JWT"}`)
 tok:=func(c map[string]any)string{b,e:=json.Marshal(c);if e!=nil{t.Fatal(e)};return sign(hdr,b,issuer)}
 good:=tok(claims());if id,e:=verifyAdmission(p,good,cert,dpop,now);e!=nil||id.subject!="alice"{t.Fatalf("valid denied: %v",e)}
 for _,tc:=range []struct{name string;field string;value any}{{"wrong issuer","iss","https://wrong.lan"},{"wrong audience","aud","wrong"},{"wrong client","azp","wrong"},{"wrong subject","sub","bob"},{"expired","exp",now.Unix()},{"future nbf","nbf",now.Add(time.Minute).Unix()},{"future iat","iat",now.Add(time.Minute).Unix()},{"long lifetime","exp",now.Add(time.Hour).Unix()},{"missing binding","cnf",nil},{"wrong token type","typ","ID"}}{t.Run(tc.name,func(t *testing.T){c:=claims();c[tc.field]=tc.value;if _,e:=verifyAdmission(p,tok(c),cert,dpop,now);e==nil{t.Fatal("accepted")}})}
 for _,tc:=range []struct{name,token string;cert tls.Certificate;key *rsa.PrivateKey}{{"wrong dpop",good,cert,other},{"other certificate",good,bob,dpop},{"bad signature",sign(hdr,[]byte(`{}`),other),cert,dpop},{"duplicate claim",sign(hdr,[]byte(`{"iss":"x","iss":"y"}`),issuer),cert,dpop},{"unknown key",sign([]byte(`{"alg":"RS256","kid":"other"}`),[]byte(`{}`),issuer),cert,dpop}}{t.Run(tc.name,func(t *testing.T){if _,e:=verifyAdmission(p,tc.token,tc.cert,tc.key,now);e==nil{t.Fatal("accepted")}})}
 if uniqueJSON([]byte(`{"iss":"a","ISS":"b"}`))||uniqueJSON([]byte(`{"cnf":{"jkt":"a","jkt":"b"}}`)){t.Fatal("ambiguous JSON accepted")}
 active=false;if _,e:=verifyAdmission(p,good,cert,dpop,now);e==nil{t.Fatal("revoked accepted")}
}
