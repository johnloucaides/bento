//go:build linux

package opentdfbridge

import (
 "bytes"
 "context"
 "crypto/aes"
 "crypto/cipher"
 "crypto/rand"
 "errors"
 "os"
 "path/filepath"
 "strings"
 "sync"
 "testing"
)

// Real AEAD, but NOT OpenTDF or KAS. This test double is test-only.
type fixtureCipher struct { a cipher.AEAD; fail bool; afterSeal func() }
func (c *fixtureCipher) Seal(_ context.Context,b []byte)([]byte,error){if c.fail{return nil,errors.New("unavailable")};n:=make([]byte,c.a.NonceSize());if _,e:=rand.Read(n);e!=nil{return nil,e};out:=c.a.Seal(n,n,b,nil);if c.afterSeal!=nil{c.afterSeal()};return out,nil}
func (c *fixtureCipher) Open(_ context.Context,b []byte)([]byte,error){if c.fail||len(b)<c.a.NonceSize(){return nil,errors.New("unavailable")};n:=c.a.NonceSize();return c.a.Open(nil,b[:n],b[n:],nil)}
func fixture(t *testing.T)(string,*fixtureCipher){t.Helper();root:=t.TempDir();if e:=os.Chmod(root,0700);e!=nil{t.Fatal(e)};key:=make([]byte,32);if _,e:=rand.Read(key);e!=nil{t.Fatal(e)};a,e:=aes.NewCipher(key);if e!=nil{t.Fatal(e)};g,e:=cipher.NewGCM(a);if e!=nil{t.Fatal(e)};return root,&fixtureCipher{a:g}}
func rid(n string)string{return strings.Repeat(n,32)}
func store(t *testing.T,root,workspace,subject string,c *fixtureCipher,allow func(bool)bool)*revisionStore{t.Helper();s,e:=openRevisionPersistence(root,workspace,subject,c,allow);if e!=nil{t.Fatal(e)};return s}
func permitted(bool)bool{return true}
func mustCommit(t *testing.T,s *revisionStore,base,op string,data []byte)string{t.Helper();id,e:=s.commit(context.Background(),base,op,data);if e!=nil{t.Fatal(e)};return id}
func TestProtectedRevisionRoundTrip(t *testing.T){ctx:=context.Background();root,c:=fixture(t);s:=store(t,root,rid("a"),"alice",c,permitted);secret:=[]byte("SYNTHETIC private slide phrase 72648");id:=mustCommit(t,s,"",rid("1"),secret);next:=mustCommit(t,s,id,rid("2"),[]byte("changed"));reopened:=store(t,root,rid("a"),"bob",c,permitted);h,e:=reopened.head(ctx);if e!=nil||h!=next{t.Fatal(h,e)};b,e:=reopened.read(ctx,id);if e!=nil||!bytes.Equal(b,secret){t.Fatal(e)};if e=filepath.Walk(s.dir,func(p string,i os.FileInfo,e error)error{if e!=nil{return e};if !i.IsDir(){b,e:=os.ReadFile(p);if e!=nil{return e};if bytes.Contains(b,secret)||bytes.Contains(b,[]byte("alice")){t.Fatalf("plaintext in %s",p)}};return nil});e!=nil{t.Fatal(e)} }
func TestRevisionRetryAndConflicts(t *testing.T){ctx:=context.Background();root,c:=fixture(t);s:=store(t,root,rid("a"),"alice",c,permitted);id:=mustCommit(t,s,"",rid("1"),[]byte("one"));next:=mustCommit(t,s,id,rid("2"),[]byte("two"));again:=store(t,root,rid("a"),"alice",c,permitted);if got:=mustCommit(t,again,"",rid("1"),[]byte("one"));got!=id{t.Fatal(got)};for _,tc:=range []struct{s *revisionStore;base,op,data string}{{again,"",rid("1"),"different"},{again,id,rid("1"),"one"},{again,id,rid("3"),"stale"},{store(t,root,rid("a"),"bob",c,permitted),"",rid("1"),"one"}}{if _,e:=tc.s.commit(ctx,tc.base,tc.op,[]byte(tc.data));!errors.Is(e,errConflict){t.Fatal(e)}};if h,e:=again.head(ctx);e!=nil||h!=next{t.Fatal(h,e)}}
func TestRevisionConcurrentWriters(t *testing.T){root,c:=fixture(t);a:=store(t,root,rid("a"),"alice",c,permitted);b:=store(t,root,rid("a"),"bob",c,permitted);base:=mustCommit(t,a,"",rid("1"),[]byte("base"));var wg sync.WaitGroup;results:=make(chan error,2);for i,s:=range []*revisionStore{a,b}{wg.Add(1);go func(i int,s *revisionStore){defer wg.Done();_,e:=s.commit(context.Background(),base,rid([]string{"2","3"}[i]),[]byte("edit"));results<-e}(i,s)};wg.Wait();close(results);wins,conflicts:=0,0;for e:=range results{if e==nil{wins++}else if errors.Is(e,errConflict){conflicts++}};if wins!=1||conflicts!=1{t.Fatal(wins,conflicts)}}
func TestRevisionFailureAndRevocation(t *testing.T){ctx:=context.Background();root,c:=fixture(t);active:=true;s:=store(t,root,rid("a"),"alice",c,func(bool)bool{return active});base:=mustCommit(t,s,"",rid("1"),[]byte("base"));c.fail=true;if _,e:=s.commit(ctx,base,rid("2"),[]byte("fail"));e==nil{t.Fatal("accepted failed seal")};c.fail=false;c.afterSeal=func(){active=false};if _,e:=s.commit(ctx,base,rid("2"),[]byte("revoked"));!errors.Is(e,errPermission){t.Fatal(e)};if _,e:=s.read(ctx,base);!errors.Is(e,errPermission){t.Fatal(e)};active=true;c.afterSeal=nil;if h,e:=s.head(ctx);e!=nil||h!=base{t.Fatal(h,e)};if _,e:=s.commit(ctx,base,rid("2"),[]byte("retry"));e!=nil{t.Fatal(e)};view:=store(t,root,rid("a"),"viewer",c,func(w bool)bool{return !w});if _,e:=view.commit(ctx,base,rid("3"),[]byte("denied"));!errors.Is(e,errPermission){t.Fatal(e)}}
func TestRevisionSubstitutionAndOrphan(t *testing.T){ctx:=context.Background();root,c:=fixture(t);s:=store(t,root,rid("a"),"alice",c,permitted);one:=mustCommit(t,s,"",rid("1"),[]byte("one"));two:=mustCommit(t,s,one,rid("2"),[]byte("two"));b,e:=os.ReadFile(filepath.Join(s.dir,one+".tdf"));if e!=nil{t.Fatal(e)};if e=os.WriteFile(filepath.Join(s.dir,rid("f")+".tdf"),b,0600);e!=nil{t.Fatal(e)};if _,e=s.read(ctx,rid("f"));e==nil{t.Fatal("orphan opened")};if e=os.WriteFile(filepath.Join(s.dir,two+".tdf"),b,0600);e!=nil{t.Fatal(e)};if _,e=s.read(ctx,two);e==nil{t.Fatal("substitution accepted")};b[0]^=1;if e=os.WriteFile(filepath.Join(s.dir,one+".tdf"),b,0600);e!=nil{t.Fatal(e)};if _,e=s.read(ctx,one);e==nil{t.Fatal("tamper accepted")}}
