//go:build linux

package opentdfbridge

import (
 "bytes"
 "context"
 "crypto/aes"
 "crypto/cipher"
 "crypto/rand"
 "encoding/json"
 "errors"
 "fmt"
 "net"
 "os"
 "path/filepath"
 "sync/atomic"
 "testing"
 "time"
)

type publishedTestCipher struct{ a cipher.AEAD }
func(c publishedTestCipher)Seal(_ context.Context,b []byte)([]byte,error){n:=make([]byte,c.a.NonceSize());if _,e:=rand.Read(n);e!=nil{return nil,e};return c.a.Seal(n,n,b,nil),nil}
func(c publishedTestCipher)Open(_ context.Context,b []byte)([]byte,error){n:=c.a.NonceSize();if len(b)<n{return nil,errRevision};return c.a.Open(nil,b[:n],b[n:],nil)}
func publishedFixture(t *testing.T)creationService{t.Helper();root,registry:=t.TempDir(),t.TempDir();for _,p:=range []string{root,registry}{if e:=os.Chmod(p,0700);e!=nil{t.Fatal(e)}};block,e:=aes.NewCipher(make([]byte,32));if e!=nil{t.Fatal(e)};a,e:=cipher.NewGCM(block);if e!=nil{t.Fatal(e)};return creationService{root,registry,"alice",publishedTestCipher{a},func()bool{return true}}}
func createPublished(t *testing.T,s creationService,kind string,data []byte)CreationReceipt{t.Helper();op,e:=s.reserve(context.Background(),kind);if e!=nil{t.Fatal(e)};r,e:=s.complete(context.Background(),op,data);if e!=nil{t.Fatal(e)};return r}
func allowPublished(string,string)bool{return true}
const publishedDoc=`{"format":"bento/slides","version":1,"docId":"imported-doc","title":"SYNTHETIC SECRET TITLE","size":{"width":1280,"height":720},"slides":[{"id":"s","elements":[{"id":"t","type":"text","html":"SYNTHETIC SECRET TEXT"}]}]}`
func TestPublishedRegistryAndPolicy(t *testing.T){ctx:=context.Background();s:=publishedFixture(t);if _,e:=s.reserve(ctx,"blank");e!=nil{t.Fatal(e)};r:=createPublished(t,s,"import",[]byte(publishedDoc));read,metadata,write:=true,true,false;var called int
 h:=publishedHost{s,func(_ string,action string)bool{switch action{case "metadata":return metadata;case "read":return read;case "write":return write};return false},func(_ context.Context,p PublishedLaunch)error{called++;if p.DocumentID!=r.DocumentID||p.Workspace!=r.Workspace||p.Revision!=r.Revision||p.Mode!="view"{t.Fatal(p)};return nil}}
 page,e:=h.List(ctx,"",nil,50);if e!=nil||len(page.Entries)!=1||page.Entries[0].ID!=r.Workspace||page.Entries[0].CanEdit||page.Entries[0].Title!="Workspace "+r.Workspace{t.Fatal(page,e)}
 if got,e:=h.Launch(ctx,r.Workspace,r.Revision,"edit");e!=nil||got!="denied"||called!=0{t.Fatal(got,e)};if got,e:=h.Launch(ctx,r.Workspace,r.Revision,"view");e!=nil||got!="accepted"||called!=1{t.Fatal(got,e)}
 if _,e=h.inventory(ctx,r.Workspace,r.Revision);!errors.Is(e,errPermission){t.Fatal(e)}
 metadata=false;page,e=h.List(ctx,"",nil,50);if e!=nil||len(page.Entries)!=0{t.Fatal(page,e)};metadata=true;read=false;if got,e:=h.Launch(ctx,r.Workspace,r.Revision,"view");e!=nil||got!="denied"{t.Fatal(got,e)};read=true
 other:=h;other.registry.subject="bob";page,e=other.List(ctx,"",nil,50);if e!=nil||len(page.Entries)!=0{t.Fatal(page,e)};if got,e:=other.Launch(ctx,r.Workspace,r.Revision,"view");e!=nil||got!="denied"{t.Fatal(got,e)}
}
func rpcPublished(t *testing.T,c net.Conn,method string,p any)channelResponse{t.Helper();raw,e:=json.Marshal(p);if e!=nil{t.Fatal(e)};id,e:=newRevisionID();if e!=nil{t.Fatal(e)};if e=writeFrame(c,channelRequest{ID:id,Method:method,Params:raw});e!=nil{t.Fatal(e)};b,e:=readFrame(c);if e!=nil{t.Fatal(e)};var reply channelResponse;if e=json.Unmarshal(b,&reply);e!=nil||reply.ID!=id{t.Fatal(e)};return reply}
func openPublishedPipe(t *testing.T,serve func(net.Conn)error)(net.Conn,func()){t.Helper();a,b:=net.Pipe();_ = a.SetDeadline(time.Now().Add(5*time.Second));done:=make(chan error,1);go func(){done<-serve(b)}();t.Cleanup(func(){_ = a.Close()});return a,func(){t.Helper();r:=rpcPublished(t,a,"close",map[string]any{});if r.Error!=""||r.Result!="closed"{t.Fatal(r)};_ = a.Close();if e:=<-done;e!=nil{t.Fatal(e)}}}
func TestPublishedChannelWorkflow(t *testing.T){ctx:=context.Background();s:=publishedFixture(t);r:=createPublished(t,s,"import",[]byte(publishedDoc));var request PublishedLaunch;h:=publishedHost{s,allowPublished,func(_ context.Context,p PublishedLaunch)error{request=p;return nil}}
 catalog,closeCatalog:=openPublishedPipe(t,func(c net.Conn)error{return serveScoped(ctx,c,h,nil,nil)});list:=rpcPublished(t,catalog,"list",map[string]any{"query":"","cursor":nil,"limit":50});if list.Error!=""||len(list.Result.(map[string]any)["entries"].([]any))!=1{t.Fatal(list)};if p:=rpcPublished(t,catalog,"open",map[string]any{});p.Error!="denied"{t.Fatal(p)};ack:=rpcPublished(t,catalog,"launch",map[string]string{"id":r.Workspace,"revision":r.Revision,"mode":"edit"});if ack.Error!=""||ack.Result!="accepted"{t.Fatal(ack)};closeCatalog()
 editor,closeEditor:=openPublishedPipe(t,func(c net.Conn)error{return h.editor(ctx,request.Workspace,request.Revision,request.Mode,c)});o:=rpcPublished(t,editor,"open",map[string]any{});if o.Error!=""||o.Result.(map[string]any)["json"]!=publishedDoc{t.Fatal(o)};changed:=string(bytes.Replace([]byte(publishedDoc),[]byte("SECRET TEXT"),[]byte("EDITED TEXT"),1));op,_:=newRevisionID();saved:=rpcPublished(t,editor,"commit",map[string]string{"base":r.Revision,"operation":op,"json":changed});if saved.Error!=""||saved.Result.(map[string]any)["kind"]!="committed"{t.Fatal(saved)};rev:=saved.Result.(map[string]any)["revision"].(string);closeEditor()
 if got,e:=h.Launch(ctx,r.Workspace,r.Revision,"view");e!=nil||got!="stale"{t.Fatal(got,e)};page,e:=h.List(ctx,"",nil,50);if e!=nil||page.Entries[0].Revision!=rev{t.Fatal(page,e)}
 view,closeView:=openPublishedPipe(t,func(c net.Conn)error{return h.editor(ctx,r.Workspace,rev,"view",c)});v:=rpcPublished(t,view,"open",map[string]any{});if v.Error!=""||v.Result.(map[string]any)["json"]!=changed{t.Fatal(v)};denied:=rpcPublished(t,view,"commit",map[string]string{"base":rev,"operation":op,"json":changed});if denied.Error!=""||denied.Result.(map[string]any)["kind"]!="denied"{t.Fatal(denied)};closeView()
 snap,e:=h.inventory(ctx,r.Workspace,rev);if e!=nil{t.Fatal(e)};diag,closeDiag:=openPublishedPipe(t,func(c net.Conn)error{return serveScoped(ctx,c,nil,nil,snap)});p:=rpcPublished(t,diag,"list",map[string]any{"revision":rev,"cursor":nil,"limit":50});if p.Error!=""||len(p.Result.(map[string]any)["objects"].([]any))!=3{t.Fatal(p)};encoded,_:=json.Marshal(p);if bytes.Contains(encoded,[]byte("SYNTHETIC")){t.Fatal("raw data exposed")};if q:=rpcPublished(t,diag,"open",map[string]any{});q.Error!="denied"{t.Fatal(q)};closeDiag()
}
func TestPublishedInventoryPagesAndRevocation(t *testing.T){ctx:=context.Background();s:=publishedFixture(t);slides:=make([]map[string]any,1487);for i:=range slides{slides[i]=map[string]any{"id":fmt.Sprintf("s-%d",i),"elements":[]any{}}};data,e:=json.Marshal(map[string]any{"format":"bento/slides","version":1,"docId":"large","size":map[string]int{"width":1280,"height":720},"slides":slides});if e!=nil{t.Fatal(e)};r:=createPublished(t,s,"import",data);var inspect atomic.Bool;inspect.Store(true);h:=publishedHost{s,func(_,action string)bool{return action!="inspect"||inspect.Load()},nil};snap,e:=h.inventory(ctx,r.Workspace,r.Revision);if e!=nil{t.Fatal(e)};defer snap.Close();var cursor *string;count:=0;seen:=map[string]bool{};for {p,e:=snap.Page(ctx,r.Revision,cursor,50);if e!=nil||p.Kind!="page"{t.Fatal(p.Kind,e)};for _,o:=range p.Objects{if seen[o.ID]{t.Fatal("duplicate")};seen[o.ID]=true;count++};if p.Next==nil{break};cursor=p.Next};if count!=1488{t.Fatal(count)};inspect.Store(false);p,e:=snap.Page(ctx,r.Revision,nil,50);if e!=nil||p.Kind!="denied"||len(p.Objects)!=0{t.Fatal(p,e)};inspect.Store(true);p,e=snap.Page(ctx,r.Revision,nil,50);if e!=nil||p.Kind!="denied"{t.Fatal(p,e)}}
func TestPublishedMissingIndexFailsClosed(t *testing.T){ctx:=context.Background();s:=publishedFixture(t);r:=createPublished(t,s,"blank",nil);h:=publishedHost{s,allowPublished,nil};if e:=os.Remove(filepath.Join(s.root,r.Workspace,"index.json"));e!=nil{t.Fatal(e)};if _,e:=h.List(ctx,"",nil,50);e==nil{t.Fatal("missing index accepted")};if _,_,e:=h.selectWorkspace(ctx,r.Workspace,r.Revision,"view");e==nil{t.Fatal("missing index selected")}}
