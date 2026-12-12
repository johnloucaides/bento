//go:build opentdf_pq_probe

package opentdfbridge

import (
 "bytes"
 "crypto/rand"
 "encoding/base64"
 "testing"

 "github.com/opentdf/platform/lib/ocrypto"
)

// Diagnostic for the exact pinned SDK dependency, not a live KAS test.
// A PASS establishes the library's KEM decryptor interface and candidate
// wrapping format, not that sdk.KASClient can consume a rewrap response.
func TestPinnedPQKEMProviderInterface(t *testing.T) {
 kp,err:=ocrypto.NewKeyPair(ocrypto.MLKEM1024Key)
 if err!=nil{t.Fatal("ML-KEM-1024 key generation unavailable")}
 pub,err:=kp.PublicKeyInPemFormat()
 if err!=nil{t.Fatal("public key encoding unavailable")}
 priv,err:=kp.PrivateKeyInPemFormat()
 if err!=nil{t.Fatal("private key encoding unavailable")}
 dec,err:=ocrypto.FromPrivatePEM(priv)
 if err!=nil{t.Fatal("KEM private key import failed")}
 typed,ok:=dec.(interface{KeyType() ocrypto.KeyType})
 if !ok||typed.KeyType()!=ocrypto.MLKEM1024Key{t.Fatal("unexpected decryptor key type")}
 if _,ok:=dec.(ocrypto.AsymDecryption);ok{t.Fatal("KEM routed to RSA decryptor")}
 dek:=make([]byte,32)
 if _,err=rand.Read(dek);err!=nil{t.Fatal("fixture randomness unavailable")}
 defer clear(dek)
 wrapped,err:=ocrypto.WrapDEK(ocrypto.MLKEM1024Key,pub,dek)
 if err!=nil{t.Fatal("KEM wrap failed")}
 entry:=pqWrapShape{Type:"mlkem-wrapped",URL:probeKAS,Protocol:"kas",KID:probeKID,WrappedKey:base64.StdEncoding.EncodeToString(wrapped)}
 if err=checkPQWrapShape([]pqWrapShape{entry},probeKAS,probeKID);err!=nil{t.Fatal("pinned provider output did not match candidate shape")}
 opened,err:=dec.Decrypt(wrapped)
 defer clear(opened)
 if err!=nil||!bytes.Equal(opened,dek){t.Fatal("KEM interface round trip failed")}
 t.Log("KEM interface round trip; not an RSA decryptor; SDK rewrap integration remains unqualified")
}
