//go:build linux

package opentdfbridge

import("context";"encoding/json";"net";"testing")
func TestTextFurnitureProfile(t *testing.T){
 var d map[string]any;if e:=json.Unmarshal(blankCreation(creationRecord{Kind:"blank-type",Workspace:"doc-1"}),&d);e!=nil{t.Fatal(e)}
 for _,c:=range []struct{key string;value any;ok bool}{{"header","<Policy> 🧪",true},{"footer","Internal sample",true},{"header","",true},{"numbering","none",true},{"numbering","number",true},{"numbering","total",true},{"header",nil,false},{"footer","\n",false},{"header","\u202e",false},{"numbering","roman",false},{"numbering",nil,false},{"footer",123,false},{"header",string(make([]byte,129)),false}}{
 p:=map[string]any{"width":816,"height":1056,"marginX":104,"marginTop":104,"marginBottom":104};p[c.key]=c.value;d["page"]=p;raw,_:=json.Marshal(d);if _,_,e:=textProfile(raw);(e==nil)!=c.ok{t.Fatal(c,e)}
 }
}
func TestPublishedPageFurniture(t *testing.T){
 ctx:=context.Background();s:=publishedFixture(t);r:=createPublished(t,s,"blank-type",nil)
 h:=publishedHost{s,allowPublished,func(context.Context,PublishedLaunch)error{return nil}}
 c,closeEditor:=openPublishedPipe(t,func(c net.Conn)error{return h.editor(ctx,r.Workspace,r.Revision,"edit",c)})
 o:=rpcPublished(t,c,"open",map[string]any{});if o.Error!=""{t.Fatal(o)}
 var d map[string]any;if e:=json.Unmarshal([]byte(o.Result.(map[string]any)["json"].(string)),&d);e!=nil{t.Fatal(e)}
 p:=d["page"].(map[string]any);p["header"]="Policy";p["footer"]="Internal";p["numbering"]="total";changed,_:=json.Marshal(d)
 op,_:=newRevisionID();q:=rpcPublished(t,c,"commit",map[string]string{"base":r.Revision,"operation":op,"json":string(changed)});if q.Error!=""||q.Result.(map[string]any)["kind"]!="committed"{t.Fatal(q)}
 rev:=q.Result.(map[string]any)["revision"].(string);closeEditor()
 v,closeView:=openPublishedPipe(t,func(c net.Conn)error{return h.editor(ctx,r.Workspace,rev,"view",c)})
 result:=rpcPublished(t,v,"open",map[string]any{});if result.Error!=""||result.Result.(map[string]any)["json"]!=string(changed){t.Fatal(result)};closeView()
}
