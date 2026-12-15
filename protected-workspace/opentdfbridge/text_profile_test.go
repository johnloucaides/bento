//go:build linux

package opentdfbridge

import (
 "bytes"
 "context"
 "encoding/json"
 "net"
 "strings"
 "testing"
)

func TestTextProfileRejectsInvalid(t *testing.T) {
 raw:=string(blankCreation(creationRecord{Kind:"blank-type",Workspace:"doc-1"}))
 if id,ro,e:=textProfile([]byte(raw));e!=nil||ro||id!="doc-1"{t.Fatal(id,ro,e)}
 cases:=[]string{
 strings.Replace(raw,`"format":"bento/type"`,`"format":"bento/slides"`,1),
 strings.Replace(raw,`"title":"Untitled"`,`"title":null`,1),
 strings.Replace(raw,`"title":"Untitled"`,`"title":"one","title":"two"`,1),
 strings.Replace(raw,`"kind":"para"`,`"kind":"para","kind":"h1"`,1),
 strings.Replace(raw,`"kind":"para"`,`"kind":"image"`,1),
 strings.Replace(raw,`"kind":"para"`,`"kind":"para","marks":[]`,1),
 strings.Replace(raw,`"width":816`,`"width":816,"width":816`,1),
 strings.Replace(raw,`"footnotes":{}`,`"footnotes":null`,1),
 strings.Replace(raw,`"title":"Untitled"`,`"title":"Untitled","readonly":null`,1),
 }
 for i,v:=range cases{if v==raw{t.Fatalf("case %d did not mutate",i)};if _,_,e:=textProfile([]byte(v));e==nil{t.Fatalf("case %d accepted",i)}}
}
func TestPublishedTextWorkflow(t *testing.T) {
 ctx:=context.Background();s:=publishedFixture(t)
 op,e:=s.reserve(ctx,"blank-type");if e!=nil{t.Fatal(e)}
 r,e:=s.complete(ctx,op,nil);if e!=nil{t.Fatal(e)}
 if retry,e:=s.complete(ctx,op,nil);e!=nil||retry!=r{t.Fatal(retry,e)}
 var launch PublishedLaunch
 h:=publishedHost{s,allowPublished,func(_ context.Context,p PublishedLaunch)error{launch=p;return nil}}
 p,e:=h.List(ctx,"",nil,50);if e!=nil||len(p.Entries)!=1||p.Entries[0].Format!="bento/type"||p.Entries[0].ID!=r.Workspace{t.Fatal(p,e)}
 if ack,e:=h.Launch(ctx,r.Workspace,r.Revision,"edit");e!=nil||ack!="accepted"||launch.Format!="bento/type"||launch.DocumentID!=r.DocumentID{t.Fatal(ack,launch,e)}
 editor,closeEditor:=openPublishedPipe(t,func(c net.Conn)error{return h.editor(ctx,r.Workspace,r.Revision,"edit",c)})
 o:=rpcPublished(t,editor,"open",map[string]any{});if o.Error!=""{t.Fatal(o)}
 raw:=o.Result.(map[string]any)["json"].(string)
 changed:=strings.Replace(raw,`"text":""`,`"text":"SYNTHETIC TEXT 🧪"`,1)
 if changed==raw{t.Fatal("no change")}
 wrong:=string(blankCreation(creationRecord{Kind:"blank",Workspace:r.DocumentID,Created:"2026-12-14T00:00:00Z"}))
 op2,_:=newRevisionID()
 if q:=rpcPublished(t,editor,"commit",map[string]string{"base":r.Revision,"operation":op2,"json":wrong});q.Error!="invalid"{t.Fatal(q)}
 op3,_:=newRevisionID()
 q:=rpcPublished(t,editor,"commit",map[string]string{"base":r.Revision,"operation":op3,"json":changed});if q.Error!=""||q.Result.(map[string]any)["kind"]!="committed"{t.Fatal(q)}
 rev:=q.Result.(map[string]any)["revision"].(string);closeEditor()
 view,closeView:=openPublishedPipe(t,func(c net.Conn)error{return h.editor(ctx,r.Workspace,rev,"view",c)})
 v:=rpcPublished(t,view,"open",map[string]any{});if v.Error!=""||v.Result.(map[string]any)["json"]!=changed{t.Fatal(v)}
 if q:=rpcPublished(t,view,"commit",map[string]string{"base":rev,"operation":op3,"json":changed});q.Error!=""||q.Result.(map[string]any)["kind"]!="denied"{t.Fatal(q)}
 closeView()
 snap,e:=h.inventory(ctx,r.Workspace,rev);if e!=nil{t.Fatal(e)};defer snap.Close()
 rows,e:=snap.Page(ctx,rev,nil,50);if e!=nil||len(rows.Objects)!=3{t.Fatal(rows,e)}
 encoded,_:=json.Marshal(rows);if bytes.Contains(encoded,[]byte("SYNTHETIC")){t.Fatal("plaintext in inspector")}
 kinds:=map[string]bool{};for _,row:=range rows.Objects{kinds[row.Type]=true}
 if !kinds["document"]||!kinds["page-spec"]||!kinds["text-block"]{t.Fatal(kinds)}
}

func TestTextRichMarks(t *testing.T){
 raw:=string(blankCreation(creationRecord{Kind:"blank-type",Workspace:"doc-1"}))
 raw=strings.Replace(raw,`"text":""`,`"text":"A🧪B","marks":[{"t":"b","from":1,"to":3}]`,1)
 if _,_,e:=textProfile([]byte(raw));e!=nil{t.Fatal(e)}
 for _,bad:=range []string{
 strings.Replace(raw,`"to":3`,`"to":5`,1),
 strings.Replace(raw,`"from":1`,`"from":null`,1),
 strings.Replace(raw,`"from":1`,`"from":1.5`,1),
 strings.Replace(raw,`"t":"b"`,`"t":"link","href":"https://example.org"`,1),
 strings.Replace(raw,`"t":"b"`,`"t":"b","t":"i"`,1),
 strings.Replace(raw,`"t":"b"`,`"t":"ins"`,1),
 }{if _,_,e:=textProfile([]byte(bad));e==nil{t.Fatal("accepted invalid mark")}}
}

func TestTextTableProfileAndInventory(t *testing.T){
 base:=string(blankCreation(creationRecord{Kind:"blank-type",Workspace:"doc-1"}))
 var d map[string]any;if e:=json.Unmarshal([]byte(base),&d);e!=nil{t.Fatal(e)}
 cells:=[]any{}
 for i,id:=range []string{"a","b","c","d"}{
  c:=map[string]any{"table":"table-1","cols":2};if i<2{c["head"]=true}
  cells=append(cells,map[string]any{"id":id,"kind":"cell","text":"SYNTHETIC CELL","cell":c})
 }
 d["body"]=cells;raw,_:=json.Marshal(d)
 if _,_,e:=textProfile(raw);e!=nil{t.Fatal(e)}
 objects,e:=projectTextInventory(raw);if e!=nil{t.Fatal(e)}
 kinds:=map[string]int{};for _,o:=range objects{kinds[o.Type]++}
 if kinds["table"]!=1||kinds["table-cell"]!=4{t.Fatal(kinds)}
 encoded,_:=json.Marshal(objects);if bytes.Contains(encoded,[]byte("SYNTHETIC CELL")){t.Fatal("cell contents exposed")}
 for _,bad:=range []string{
 strings.Replace(string(raw),`"cols":2`,`"cols":3`,1),
 strings.Replace(string(raw),`"head":true`,`"head":null`,1),
 strings.Replace(string(raw),`"table":"table-1"`,`"table":"a"`,1),
 strings.Replace(string(raw),`"kind":"cell"`,`"kind":"para"`,1),
 strings.Replace(string(raw),`"cols":2`,`"cols":2,"cols":2`,1),
 }{if _,_,e:=textProfile([]byte(bad));e==nil{t.Fatal("accepted invalid cell")}}
 d["body"]=cells[:3];bad,_:=json.Marshal(d);if _,_,e:=textProfile(bad);e==nil{t.Fatal("accepted partial row")}
}
