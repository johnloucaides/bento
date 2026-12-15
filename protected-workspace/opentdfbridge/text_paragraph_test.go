//go:build linux

package opentdfbridge

import("context";"encoding/json";"net";"strings";"testing")

func TestTextParagraphProfile(t *testing.T){
 raw:=string(blankCreation(creationRecord{Kind:"blank-type",Workspace:"doc-1"}))
 for _,c:=range []struct{name,fields string;ok bool}{
  {"presets",`"align":"center","lh":1.15,"sb":12,"sa":24`,true},
  {"zero margins",`"align":"justify","lh":2,"sb":0,"sa":0`,true},
  {"invalid alignment",`"align":"center;color:red"`,false},
  {"null alignment",`"align":null`,false},
  {"string height",`"lh":"1.5"`,false},
  {"unsupported height",`"lh":1.2`,false},
  {"null height",`"lh":null`,false},
  {"negative margin",`"sb":-1`,false},
  {"large margin",`"sa":97`,false},
  {"null margin",`"sb":null`,false},
  {"arbitrary style",`"style":"color:red"`,false},
  {"duplicate alignment",`"align":"left","align":"right"`,false},
 }{t.Run(c.name,func(t *testing.T){v:=strings.Replace(raw,`"text":""`,`"text":"",`+c.fields,1);if v==raw{t.Fatal("fixture unchanged")};_,_,e:=textProfile([]byte(v));if (e==nil)!=c.ok{t.Fatal(e)}})}
 t.Run("cell margins refused",func(t *testing.T){v:=strings.Replace(raw,`"kind":"para"`,`"kind":"cell","cell":{"table":"table-1","cols":1},"align":"right","lh":2`,1);if _,_,e:=textProfile([]byte(v));e!=nil{t.Fatal(e)};v=strings.Replace(v,`"lh":2`,`"lh":2,"sb":6`,1);if _,_,e:=textProfile([]byte(v));e==nil{t.Fatal("accepted cell margin")}})
}
func TestPublishedParagraphFormatting(t *testing.T){
 ctx:=context.Background();s:=publishedFixture(t);r:=createPublished(t,s,"blank-type",nil)
 h:=publishedHost{s,allowPublished,func(context.Context,PublishedLaunch)error{return nil}}
 c,closeEditor:=openPublishedPipe(t,func(c net.Conn)error{return h.editor(ctx,r.Workspace,r.Revision,"edit",c)})
 o:=rpcPublished(t,c,"open",map[string]any{});if o.Error!=""{t.Fatal(o)}
 raw:=o.Result.(map[string]any)["json"].(string)
 changed:=strings.Replace(raw,`"text":""`,`"text":"alpha beta","align":"right","lh":1.15,"sb":6,"sa":18`,1);if changed==raw{t.Fatal("no edit")}
 op,_:=newRevisionID();q:=rpcPublished(t,c,"commit",map[string]string{"base":r.Revision,"operation":op,"json":changed});if q.Error!=""||q.Result.(map[string]any)["kind"]!="committed"{t.Fatal(q)}
 rev:=q.Result.(map[string]any)["revision"].(string);closeEditor()
 view,closeView:=openPublishedPipe(t,func(c net.Conn)error{return h.editor(ctx,r.Workspace,rev,"view",c)})
 v:=rpcPublished(t,view,"open",map[string]any{});if v.Error!=""||v.Result.(map[string]any)["json"]!=changed{t.Fatal(v)};closeView()
 var d struct{Body []struct{ID string}};if e:=json.Unmarshal([]byte(changed),&d);e!=nil{t.Fatal(e)}
 accepted,e:=replaceProposalText([]byte(changed),d.Body[0].ID,6,10,"gamma");if e!=nil{t.Fatal(e)}
 var got map[string]any;if e=json.Unmarshal(accepted,&got);e!=nil{t.Fatal(e)};b:=got["body"].([]any)[0].(map[string]any)
 if b["text"]!="alpha gamma"||b["align"]!="right"||b["lh"]!=1.15||b["sb"]!=float64(6)||b["sa"]!=float64(18){t.Fatal(b)}
}
