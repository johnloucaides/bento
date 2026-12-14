//go:build linux

package opentdfbridge

import (
 "bytes"
 "context"
 "encoding/json"
 "errors"
 "net"
 "testing"
)

// The shared library must route both formats from host-verified metadata,
// never from renderer-supplied editor or document identity selectors.
func TestPublishedMixedWorkspace(t *testing.T){
 ctx:=context.Background();s:=publishedFixture(t)
 doc:=createPublished(t,s,"blank-type",nil);slides:=createPublished(t,s,"blank",nil)
 var launched PublishedLaunch
 h:=publishedHost{s,allowPublished,func(_ context.Context,p PublishedLaunch)error{launched=p;return nil}}
 page,e:=h.List(ctx,"",nil,50);if e!=nil||len(page.Entries)!=2{t.Fatal(page,e)}
 formats:=map[string]string{};for _,r:=range page.Entries{formats[r.ID]=r.Format}
 if formats[doc.Workspace]!="bento/type"||formats[slides.Workspace]!="bento/slides"{t.Fatal(formats)}
 for _,r:=range []CreationReceipt{doc,slides}{
  if ack,e:=h.Launch(ctx,r.Workspace,r.Revision,"edit");e!=nil||ack!="accepted"||launched.Format!=formats[r.Workspace]||launched.DocumentID!=r.DocumentID{t.Fatal(ack,launched,e)}
 }
 c,closeDoc:=openPublishedPipe(t,func(c net.Conn)error{return h.editor(ctx,doc.Workspace,doc.Revision,"edit",c)})
 opened:=rpcPublished(t,c,"open",map[string]any{});if opened.Error!=""{t.Fatal(opened)}
 raw:=opened.Result.(map[string]any)["json"].(string)
 changed:=string(bytes.Replace([]byte(raw),[]byte(`"text":""`),[]byte(`"text":"MIXED SYNTHETIC CONTENT"`),1));if changed==raw{t.Fatal("no edit")}
 op,_:=newRevisionID();saved:=rpcPublished(t,c,"commit",map[string]string{"base":doc.Revision,"operation":op,"json":changed});if saved.Error!=""||saved.Result.(map[string]any)["kind"]!="committed"{t.Fatal(saved)}
 rev:=saved.Result.(map[string]any)["revision"].(string);closeDoc()
 page,e=h.List(ctx,"",nil,50);if e!=nil||len(page.Entries)!=2{t.Fatal(page,e)}
 for _,r:=range page.Entries{if (r.ID==doc.Workspace&&r.Revision!=rev)||(r.ID==slides.Workspace&&r.Revision!=slides.Revision){t.Fatal(r)}}
 if ack,e:=h.Launch(ctx,doc.Workspace,doc.Revision,"view");e!=nil||ack!="stale"{t.Fatal(ack,e)}
 view,closeView:=openPublishedPipe(t,func(c net.Conn)error{return h.editor(ctx,doc.Workspace,rev,"view",c)})
 opened=rpcPublished(t,view,"open",map[string]any{});if opened.Error!=""||opened.Result.(map[string]any)["json"]!=changed{t.Fatal(opened)};closeView()
 slideEditor,closeSlides:=openPublishedPipe(t,func(c net.Conn)error{return h.editor(ctx,slides.Workspace,slides.Revision,"edit",c)})
 opened=rpcPublished(t,slideEditor,"open",map[string]any{});if opened.Error!=""{t.Fatal(opened)}
 if r:=rpcPublished(t,slideEditor,"review.list",map[string]any{});r.Error!="denied"{t.Fatal(r)}
 closeSlides()
 other:=h;other.registry.subject="bob";if _,_,e:=other.selectWorkspace(ctx,doc.Workspace,rev,"view");!errors.Is(e,errPermission){t.Fatal(e)}
 snap,e:=h.inventory(ctx,doc.Workspace,rev);if e!=nil{t.Fatal(e)};defer snap.Close();rows,e:=snap.Page(ctx,rev,nil,50);if e!=nil||len(rows.Objects)!=3{t.Fatal(rows,e)};encoded,_:=json.Marshal(rows);if bytes.Contains(encoded,[]byte("MIXED SYNTHETIC CONTENT")){t.Fatal("content exposed")}
}
