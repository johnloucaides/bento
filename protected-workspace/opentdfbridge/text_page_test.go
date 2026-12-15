//go:build linux

package opentdfbridge

import("context";"encoding/json";"net";"testing")
func TestTextPageProfile(t *testing.T){
 var d map[string]any;if e:=json.Unmarshal(blankCreation(creationRecord{Kind:"blank-type",Workspace:"doc-1"}),&d);e!=nil{t.Fatal(e)}
 margins:=[]int{24,48,72,96,104,120,144}
 for _,size:=range [][2]int{{816,1056},{1056,816},{794,1123},{1123,794},{816,1344},{1344,816}}{for _,x:=range margins{for _,top:=range margins{for _,bottom:=range margins{
 d["page"]=map[string]any{"width":size[0],"height":size[1],"marginX":x,"marginTop":top,"marginBottom":bottom};raw,_:=json.Marshal(d);if _,_,e:=textProfile(raw);e!=nil{t.Fatal(size,x,top,bottom,e)}
 }}}}
 for _,c:=range []struct{key string;value any}{{"width",1},{"height",9999},{"marginX",0},{"marginTop",nil},{"marginBottom",145},{"marginX","96"},{"marginX",72.5},{"marginLeft",48},{"width",nil}}{
 p:=map[string]any{"width":816,"height":1056,"marginX":104,"marginTop":104,"marginBottom":104};p[c.key]=c.value;d["page"]=p;raw,_:=json.Marshal(d);if _,_,e:=textProfile(raw);e==nil{t.Fatal("accepted",c)}
 }
}
func TestPublishedPageLayout(t *testing.T){
 ctx:=context.Background();s:=publishedFixture(t);r:=createPublished(t,s,"blank-type",nil)
 h:=publishedHost{s,allowPublished,func(context.Context,PublishedLaunch)error{return nil}}
 c,closeEditor:=openPublishedPipe(t,func(c net.Conn)error{return h.editor(ctx,r.Workspace,r.Revision,"edit",c)})
 o:=rpcPublished(t,c,"open",map[string]any{});if o.Error!=""{t.Fatal(o)}
 var d map[string]any;if e:=json.Unmarshal([]byte(o.Result.(map[string]any)["json"].(string)),&d);e!=nil{t.Fatal(e)}
 d["page"]=map[string]any{"width":1123,"height":794,"marginX":48,"marginTop":72,"marginBottom":96};changed,_:=json.Marshal(d)
 op,_:=newRevisionID();q:=rpcPublished(t,c,"commit",map[string]string{"base":r.Revision,"operation":op,"json":string(changed)});if q.Error!=""||q.Result.(map[string]any)["kind"]!="committed"{t.Fatal(q)}
 rev:=q.Result.(map[string]any)["revision"].(string);closeEditor()
 v,closeView:=openPublishedPipe(t,func(c net.Conn)error{return h.editor(ctx,r.Workspace,rev,"view",c)})
 result:=rpcPublished(t,v,"open",map[string]any{});if result.Error!=""||result.Result.(map[string]any)["json"]!=string(changed){t.Fatal(result)};closeView()
}
