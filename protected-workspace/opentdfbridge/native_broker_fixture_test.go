//go:build linux

package opentdfbridge

import (
 "context"
 "crypto/aes"
 "crypto/cipher"
 "crypto/rand"
 "os"
 "strings"
 "testing"
)

// Test-only deterministic key, never an OpenTDF implementation or an
// authorization provider. The public SDK-backed constructor is not involved.
type nativeFixtureCipher struct{ a cipher.AEAD }
func (c nativeFixtureCipher) Seal(_ context.Context,b []byte)([]byte,error){n:=make([]byte,c.a.NonceSize());if _,e:=rand.Read(n);e!=nil{return nil,e};return c.a.Seal(n,n,b,nil),nil}
func (c nativeFixtureCipher) Open(_ context.Context,b []byte)([]byte,error){n:=c.a.NonceSize();if len(b)<n{return nil,errRevision};return c.a.Open(nil,b[:n],b[n:],nil)}
type nativeFixtureStore struct{ s *revisionStore }
func (r nativeFixtureStore) Read(ctx context.Context,id string)([]byte,error){return r.s.read(ctx,id)}
func (r nativeFixtureStore) Commit(ctx context.Context,base,op string,data []byte)(string,error){return r.s.commit(ctx,base,op,data)}
type fixturePipes struct{ in,out *os.File }
func (p fixturePipes) Read(b []byte)(int,error){return p.in.Read(b)}
func (p fixturePipes) Write(b []byte)(int,error){return p.out.Write(b)}
func (p fixturePipes) Close()error{_ = p.in.Close();return p.out.Close()}

// Launched only by the synthetic Node integration test. Uses inherited
// descriptors 3 and 4, not a socket listener or browser-accessible endpoint.
func TestNativeBrokerChild(t *testing.T){
 if os.Getenv("BENTO_NATIVE_FIXTURE")!="1"{t.Skip("child-process fixture")}
 ctx:=context.Background()
 block,e:=aes.NewCipher(make([]byte,32));if e!=nil{t.Fatal(e)};a,e:=cipher.NewGCM(block);if e!=nil{t.Fatal(e)}
 allow:=func(bool)bool{return true}
 store,e:=openRevisionPersistence(os.Getenv("BENTO_FIXTURE_ROOT"),strings.Repeat("a",32),"synthetic-user",nativeFixtureCipher{a},allow);if e!=nil{t.Fatal(e)}
 head,e:=store.head(ctx);if e!=nil{t.Fatal(e)}
 if head==""{head,e=store.commit(ctx,"",strings.Repeat("1",32),[]byte(`{"format":"bento/slides","docId":"fixture-doc","title":"SYNTHETIC initial","slides":[{"id":"s1","elements":[]}]}`));if e!=nil{t.Fatal(e)}}
 mode:=os.Getenv("BENTO_FIXTURE_MODE");if mode!="view"&&mode!="edit"{t.Fatal("invalid fixture mode")}
 p:=fixturePipes{os.NewFile(3,"fixture-request"),os.NewFile(4,"fixture-response")};if p.in==nil||p.out==nil{t.Fatal("missing pipes")}
 if e=serveScoped(ctx,p,nil,&editorChannel{revisions:nativeFixtureStore{store},revision:head,documentID:"fixture-doc",mode:mode,allow:allow},nil);e!=nil{t.Fatal(e)}
}
