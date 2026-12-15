//go:build linux

package opentdfbridge

import("bytes";"context";"crypto/aes";"crypto/cipher";"crypto/rand";"errors";"os";"testing")

// Generated-key AES-GCM test cipher: synthetic component evidence only.
type reviewQualificationCipher struct{cipher.AEAD}
func(c reviewQualificationCipher) Seal(_ context.Context,b []byte)([]byte,error){n:=make([]byte,c.NonceSize());if _,e:=rand.Read(n);e!=nil{return nil,e};return c.AEAD.Seal(n,n,b,nil),nil}
func(c reviewQualificationCipher) Open(_ context.Context,b []byte)([]byte,error){n:=c.NonceSize();if len(b)<n{return nil,errRevision};return c.AEAD.Open(nil,b[:n],b[n:],nil)}
func TestTrackedChangePersistence(t *testing.T){
 ctx:=context.Background();key:=make([]byte,32);if _,e:=rand.Read(key);e!=nil{t.Fatal(e)};block,e:=aes.NewCipher(key);if e!=nil{t.Fatal(e)};a,e:=cipher.NewGCM(block);if e!=nil{t.Fatal(e)};root:=t.TempDir();if e=os.Chmod(root,0700);e!=nil{t.Fatal(e)};op:=func()string{x,e:=newRevisionID();if e!=nil{t.Fatal(e)};return x};w:=op();allow:=func(bool)bool{return true};yes:=func()bool{return true};no:=func()bool{return false}
 s,e:=openRevisionPersistence(root,w,"alice",reviewQualificationCipher{a},allow);if e!=nil{t.Fatal(e)};other,e:=openRevisionPersistence(root,w,"bob",reviewQualificationCipher{a},allow);if e!=nil{t.Fatal(e)}
 data:=[]byte(`{"format":"bento/type","version":1,"docId":"doc-1","title":"Test","page":{"width":816,"height":1056,"marginX":104,"marginTop":104,"marginBottom":104},"body":[{"id":"p","kind":"para","text":"A🧪B"}],"footnotes":{},"revisions":[],"signatures":{}}`)
 base,e:=s.commit(ctx,"",op(),data);if e!=nil{t.Fatal(e)}
 q:=ChangeRequest{Base:base,Operation:op(),Kind:"change.propose",BlockID:"p",From:1,To:3,Text:"X"};p,e:=s.actOnChange(ctx,q,yes);if e!=nil{t.Fatal(e)}
 t.Run("proposal unchanged content",func(t *testing.T){got,e:=s.read(ctx,p.Revision);if e!=nil||!bytes.Equal(got,data){t.Fatal(e)}})
 t.Run("proposal exact retry",func(t *testing.T){got,e:=s.actOnChange(ctx,q,yes);if e!=nil||got!=p{t.Fatal(got,e)}})
 t.Run("changed proposal retry",func(t *testing.T){bad:=q;bad.Text="Y";if _,e:=s.actOnChange(ctx,bad,yes);!errors.Is(e,errConflict){t.Fatal(e)}})
 d:=ChangeRequest{Base:p.Revision,Operation:op(),Kind:"change.accept",Proposal:p.Revision}
 t.Run("decision denied",func(t *testing.T){if _,e:=other.actOnChange(ctx,d,no);!errors.Is(e,errPermission){t.Fatal(e)}})
 var accepted CommentReceipt
 t.Run("accept by other actor",func(t *testing.T){accepted,e=other.actOnChange(ctx,d,yes);if e!=nil{t.Fatal(e)};got,e:=s.read(ctx,accepted.Revision);if e!=nil||!bytes.Contains(got,[]byte(`"text":"AXB"`)){t.Fatal(string(got),e)}})
 if accepted.Revision==""{t.Fatal("accept failed")}
 t.Run("decision replay",func(t *testing.T){got,e:=other.actOnChange(ctx,d,yes);if e!=nil||got!=accepted{t.Fatal(got,e)}})
 t.Run("wrong actor replay",func(t *testing.T){if _,e:=s.actOnChange(ctx,d,yes);!errors.Is(e,errConflict){t.Fatal(e)}})
 t.Run("historical author and decision",func(t *testing.T){v,e:=s.reviewSnapshot(ctx,accepted.Revision,yes);if e!=nil||len(v.Proposals)!=1{t.Fatal(v,e)};p:=v.Proposals[0];if p.Author!="alice"||p.Decision==nil||p.Decision.Author!="bob"||p.Outcome!="change.accept"{t.Fatal(p)};v,e=s.reviewSnapshot(ctx,p.ID,yes);if e!=nil||v.Proposals[0].Decision!=nil{t.Fatal(v,e)}})
 got,e:=s.read(ctx,accepted.Revision);if e!=nil{t.Fatal(e)}
 q=ChangeRequest{Base:accepted.Revision,Operation:op(),Kind:"change.propose",BlockID:"p",From:0,To:1};p,e=s.actOnChange(ctx,q,yes);if e!=nil{t.Fatal(e)}
 head,e:=s.commit(ctx,p.Revision,op(),got);if e!=nil{t.Fatal(e)}
 d=ChangeRequest{Base:head,Operation:op(),Kind:"change.accept",Proposal:p.Revision}
 t.Run("stale accept refused",func(t *testing.T){if _,e:=other.actOnChange(ctx,d,yes);!errors.Is(e,errConflict){t.Fatal(e)}})
 t.Run("stale reject unchanged",func(t *testing.T){d.Kind="change.reject";r,e:=other.actOnChange(ctx,d,yes);if e!=nil{t.Fatal(e)};final,e:=s.read(ctx,r.Revision);if e!=nil||!bytes.Equal(final,got){t.Fatal(e)};v,e:=s.reviewSnapshot(ctx,r.Revision,yes);if e!=nil||len(v.Proposals)!=2||!v.Proposals[1].Stale||v.Proposals[1].Outcome!="change.reject"{t.Fatal(v,e)}})
}
