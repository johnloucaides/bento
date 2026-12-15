//go:build linux

package opentdfbridge

import (
 "bytes"
 "context"
 "crypto/sha512"
 "errors"
 "os"
 "path/filepath"
 "testing"
)

func portableFixture(t *testing.T)(publishedHost,CreationReceipt,string){
 t.Helper();ctx:=context.Background();svc:=publishedFixture(t);r:=createPublished(t,svc,"blank-type",nil);h:=publishedHost{svc,allowPublished,nil};s,e:=h.store(r);if e!=nil{t.Fatal(e)}
 data,e:=s.read(ctx,r.Revision);if e!=nil{t.Fatal(e)};data=bytes.Replace(data,[]byte(`"text":""`),[]byte(`"text":"PORTABLE SYNTHETIC SECRET"`),1);op,_:=newRevisionID();rev,e:=s.commit(ctx,r.Revision,op,data);if e!=nil{t.Fatal(e)};return h,r,rev
}
func TestPublishedPortableSource(t *testing.T){
 ctx:=context.Background();h,r,rev:=portableFixture(t);dir:=filepath.Join(h.registry.root,r.Workspace)
 t.Run("exact history and ciphertext",func(t *testing.T){
  orphan,_:=newRevisionID();if e:=publish(dir,orphan+".tdf",[]byte("unreachable"));e!=nil{t.Fatal(e)}
  got,e:=h.collectPortableSource(ctx,r.Workspace,rev);if e!=nil{t.Fatal(e)};if got.Head!=rev||got.Workspace!=r.Workspace||len(got.Revisions)!=2||got.Revisions[0].ID!=r.Revision||got.Revisions[1].Parent!=r.Revision||got.Revisions[1].ID!=rev{t.Fatal("incorrect history")}
  for _,m:=range got.Revisions{b,e:=readBounded(filepath.Join(dir,m.ID+".tdf"),portableSourceLimit);if e!=nil||!bytes.Equal(b,m.Ciphertext)||sha512.Sum384(b)!=m.Digest||bytes.Contains(b,[]byte("PORTABLE SYNTHETIC SECRET")){t.Fatal("incorrect ciphertext")}}
  got.Revisions[0].Ciphertext[0]^=1;again,e:=h.collectPortableSource(ctx,r.Workspace,rev);if e!=nil||again.Revisions[0].Digest!=got.Revisions[0].Digest{t.Fatal("source mutated")}
 })
 t.Run("stale selection",func(t *testing.T){got,e:=h.collectPortableSource(ctx,r.Workspace,r.Revision);if !errors.Is(e,errConflict)||len(got.Revisions)!=0{t.Fatal(e)}})
 for _,action:=range []string{"read","metadata","export","history.read","review.read"}{t.Run("deny "+action,func(t *testing.T){v:=h;v.policy=func(_ string,a string)bool{return a!=action};got,e:=v.collectPortableSource(ctx,r.Workspace,rev);if !errors.Is(e,errPermission)||len(got.Revisions)!=0{t.Fatal(e)}})}
 t.Run("wrong owner",func(t *testing.T){v:=h;v.registry.subject="bob";got,e:=v.collectPortableSource(ctx,r.Workspace,rev);if e==nil||len(got.Revisions)!=0{t.Fatal("owner mismatch accepted")}})
 t.Run("cancelled",func(t *testing.T){c,cancel:=context.WithCancel(ctx);cancel();got,e:=h.collectPortableSource(c,r.Workspace,rev);if !errors.Is(e,context.Canceled)||len(got.Revisions)!=0{t.Fatal(e)}})
 t.Run("ciphertext swap and tamper",func(t *testing.T){
  path:=filepath.Join(dir,rev+".tdf");original,e:=os.ReadFile(path);if e!=nil{t.Fatal(e)};defer func(){if e:=publish(dir,rev+".tdf",original);e!=nil{t.Fatal(e)}}()
  prior,e:=os.ReadFile(filepath.Join(dir,r.Revision+".tdf"));if e!=nil{t.Fatal(e)}
  corrupted:=bytes.Clone(original);corrupted[len(corrupted)-1]^=1
  for _,b:=range [][]byte{prior,corrupted}{if e=publish(dir,rev+".tdf",b);e!=nil{t.Fatal(e)};got,e:=h.collectPortableSource(ctx,r.Workspace,rev);if e==nil||len(got.Revisions)!=0{t.Fatal("accepted invalid ciphertext")}}
 })
 t.Run("missing historical ciphertext",func(t *testing.T){p:=filepath.Join(dir,r.Revision+".tdf");b,e:=os.ReadFile(p);if e!=nil{t.Fatal(e)};if e=os.Remove(p);e!=nil{t.Fatal(e)};defer func(){if e:=publish(dir,r.Revision+".tdf",b);e!=nil{t.Fatal(e)}}();got,e:=h.collectPortableSource(ctx,r.Workspace,rev);if e==nil||len(got.Revisions)!=0{t.Fatal("partial export")}})
}

type portableRevokingCipher struct{ revisionCipher; revoke func(); opens int }
func(c *portableRevokingCipher)Open(ctx context.Context,b []byte)([]byte,error){c.opens++;plain,e:=c.revisionCipher.Open(ctx,b);c.revoke();return plain,e}
func TestPublishedPortableSourceRevocation(t *testing.T){ctx:=context.Background();h,r,rev:=portableFixture(t);allowed:=true;c:=&portableRevokingCipher{revisionCipher:h.registry.cipher,revoke:func(){allowed=false}};h.registry.cipher=c;h.policy=func(_ string,a string)bool{return a!="export"||allowed};got,e:=h.collectPortableSource(ctx,r.Workspace,rev);if !errors.Is(e,errPermission)||len(got.Revisions)!=0||c.opens!=1{t.Fatal(e,c.opens)}}
