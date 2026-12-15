//go:build linux

package opentdfbridge

import (
 "bytes"
 "context"
 "errors"
 "net"
 "encoding/json"
 "reflect"
 "strings"
 "encoding/base64"
 "testing"
 "unicode/utf16"
)

func TestCommentAtomicRevisionAndReplay(t *testing.T){
 ctx:=context.Background();source:=publishedFixture(t)
 r:=createPublished(t,source,"blank-type",nil)
 h:=publishedHost{source,allowPublished,nil}
 s,e:=h.store(r);if e!=nil{t.Fatal(e)}
 data,e:=s.read(ctx,r.Revision);if e!=nil{t.Fatal(e)}
 data=bytes.Replace(data,[]byte(`"text":""`),[]byte(`"text":"A🧪B"`),1)
 op,_:=newRevisionID();base,e:=s.commit(ctx,r.Revision,op,data);if e!=nil{t.Fatal(e)}
 op,_=newRevisionID();q:=CommentRequest{Base:base,Operation:op,BlockID:r.DocumentID+"-paragraph",From:1,To:3,Text:"SYNTHETIC REVIEW"}
 receipt,e:=h.createComment(ctx,r.Workspace,q);if e!=nil{t.Fatal(e)}
 retry,e:=h.createComment(ctx,r.Workspace,q);if e!=nil||retry!=receipt{t.Fatal(retry,e)}
 changed:=q;changed.Text+="!";if _,e=h.createComment(ctx,r.Workspace,changed);!errors.Is(e,errConflict){t.Fatal(e)}
 if _,e=s.commit(ctx,base,q.Operation,data);!errors.Is(e,errConflict){t.Fatal("ordinary commit reused review operation",e)}
 x,e:=s.index();if e!=nil||len(x.Revisions)!=3{t.Fatal(x,e)}
 env,e:=s.load(ctx,x.Revisions[2]);if e!=nil||env.Subject!="alice"||env.Parent!=base||!sameComment(env.Review,q)||!bytes.Equal(env.Data,data){t.Fatal("review envelope invalid",e)}
 // A later normal save cannot erase the historical event or rewrite its author.
 op,_=newRevisionID();next,e:=s.commit(ctx,receipt.Revision,op,data);if e!=nil||next==receipt.Revision{t.Fatal(e)}
 stale:=q;stale.Operation,_=newRevisionID();if _,e=h.createComment(ctx,r.Workspace,stale);!errors.Is(e,errConflict){t.Fatal(e)}
 x,e=s.index();if e!=nil||len(x.Revisions)!=4{t.Fatal(x,e)}
}
func TestCommentPolicyAndAnchor(t *testing.T){
 ctx:=context.Background();source:=publishedFixture(t);r:=createPublished(t,source,"blank-type",nil)
 review:=false;h:=publishedHost{source,func(_ string,action string)bool{return action!="review"||review},nil}
 s,e:=h.store(r);if e!=nil{t.Fatal(e)}
 data,e:=s.read(ctx,r.Revision);if e!=nil{t.Fatal(e)}
 data=bytes.Replace(data,[]byte(`"text":""`),[]byte(`"text":"A🧪B"`),1)
 op,_:=newRevisionID();base,e:=s.commit(ctx,r.Revision,op,data);if e!=nil{t.Fatal(e)}
 op,_=newRevisionID();q:=CommentRequest{Base:base,Operation:op,BlockID:r.DocumentID+"-paragraph",From:1,To:3,Text:"review"}
 if _,e=h.createComment(ctx,r.Workspace,q);!errors.Is(e,errPermission){t.Fatal(e)}
 review=true
 for _,bounds:=range [][2]int{{1,2},{2,3},{0,5},{2,2}}{bad:=q;bad.From=bounds[0];bad.To=bounds[1];if _,e=h.createComment(ctx,r.Workspace,bad);e==nil{t.Fatal("invalid selection accepted")}}
 q.BlockID="missing";if _,e=h.createComment(ctx,r.Workspace,q);e==nil{t.Fatal("missing block accepted")}
 head,e:=s.head(ctx);if e!=nil||head!=base{t.Fatal(head,e)}
}

func TestReviewSnapshotReplyResolve(t *testing.T){
 ctx:=context.Background();source:=publishedFixture(t);r:=createPublished(t,source,"blank-type",nil)
 h:=publishedHost{source,allowPublished,nil};s,e:=h.store(r);if e!=nil{t.Fatal(e)}
 data,e:=s.read(ctx,r.Revision);if e!=nil{t.Fatal(e)};data=bytes.Replace(data,[]byte(`"text":""`),[]byte(`"text":"A🧪B"`),1)
 op,_:=newRevisionID();base,e:=s.commit(ctx,r.Revision,op,data);if e!=nil{t.Fatal(e)}
 op,_=newRevisionID();created,e:=h.createComment(ctx,r.Workspace,CommentRequest{Base:base,Operation:op,BlockID:r.DocumentID+"-paragraph",From:1,To:3,Text:"first"});if e!=nil{t.Fatal(e)}
 op,_=newRevisionID();reply:=ReviewActionRequest{Base:created.Revision,Operation:op,Thread:created.Revision,Kind:"comment.reply",Text:"second"}
 replied,e:=h.actOnReview(ctx,r.Workspace,reply);if e!=nil{t.Fatal(e)}
 retry,e:=h.actOnReview(ctx,r.Workspace,reply);if e!=nil||retry!=replied{t.Fatal(retry,e)}
 altered:=reply;altered.Text="changed";if _,e=h.actOnReview(ctx,r.Workspace,altered);!errors.Is(e,errConflict){t.Fatal(e)}
 op,_=newRevisionID();resolve:=ReviewActionRequest{Base:replied.Revision,Operation:op,Thread:created.Revision,Kind:"comment.resolve"}
 resolved,e:=h.actOnReview(ctx,r.Workspace,resolve);if e!=nil{t.Fatal(e)}
 retry,e=h.actOnReview(ctx,r.Workspace,resolve);if e!=nil||retry!=resolved{t.Fatal(retry,e)}
 for _,step:=range []struct{rev string;n,msg int;resolved bool}{{base,0,0,false},{created.Revision,1,1,false},{replied.Revision,1,2,false},{resolved.Revision,1,2,true}}{
  v,e:=h.reviewSnapshot(ctx,r.Workspace,step.rev);if e!=nil||v.Revision!=step.rev||len(v.Threads)!=step.n{t.Fatal(v,e)}
  if step.n==0{continue};th:=v.Threads[0]
  if th.ID!=created.Revision||th.AnchorRevision!=base||th.From!=1||th.To!=3||th.BlockID!=r.DocumentID+"-paragraph"||len(th.Messages)!=step.msg||(th.Resolution!=nil)!=step.resolved{t.Fatal(th)}
  for _,m:=range th.Messages{if m.Author!="alice"||m.At==""{t.Fatal(m)}}
  if th.Resolution!=nil&&(th.Resolution.Author!="alice"||th.Resolution.Revision!=resolved.Revision){t.Fatal(th.Resolution)}
 }
 reply.Base=resolved.Revision;reply.Operation,_=newRevisionID();if _,e=h.actOnReview(ctx,r.Workspace,reply);!errors.Is(e,errConflict){t.Fatal(e)}
 resolve.Base=resolved.Revision;resolve.Operation,_=newRevisionID();if _,e=h.actOnReview(ctx,r.Workspace,resolve);!errors.Is(e,errConflict){t.Fatal(e)}
 nextData,e:=s.read(ctx,resolved.Revision);if e!=nil||!bytes.Equal(nextData,data){t.Fatal("review changed content",e)}
}
func TestReviewDistinctPoliciesAndHistoricalRead(t *testing.T){
 ctx:=context.Background();source:=publishedFixture(t);r:=createPublished(t,source,"blank-type",nil)
 read,write,review,resolve:=true,true,true,false
 h:=publishedHost{source,func(_ string,a string)bool{switch a{case "metadata","read":return true;case "write":return write;case "review.read":return read;case "review":return review;case "review.resolve":return resolve};return false},nil}
 s,e:=h.store(r);if e!=nil{t.Fatal(e)}
 data,e:=s.read(ctx,r.Revision);if e!=nil{t.Fatal(e)};data=bytes.Replace(data,[]byte(`"text":""`),[]byte(`"text":"abc"`),1)
 op,_:=newRevisionID();base,e:=s.commit(ctx,r.Revision,op,data);if e!=nil{t.Fatal(e)}
 op,_=newRevisionID();created,e:=h.createComment(ctx,r.Workspace,CommentRequest{Base:base,Operation:op,BlockID:r.DocumentID+"-paragraph",From:0,To:1,Text:"first"});if e!=nil{t.Fatal(e)}
 op,_=newRevisionID();q:=ReviewActionRequest{Base:created.Revision,Operation:op,Thread:created.Revision,Kind:"comment.resolve"}
 if _,e=h.actOnReview(ctx,r.Workspace,q);!errors.Is(e,errPermission){t.Fatal(e)}
 write=false;if _,e=h.reviewSnapshot(ctx,r.Workspace,created.Revision);e!=nil{t.Fatal(e)}
 read=false;if v,e:=h.reviewSnapshot(ctx,r.Workspace,created.Revision);!errors.Is(e,errPermission)||len(v.Threads)!=0{t.Fatal(v,e)}
 read=true;write=true;resolve=true;review=false;if _,e=h.actOnReview(ctx,r.Workspace,q);!errors.Is(e,errPermission){t.Fatal(e)}
 review=true;other:=h;other.registry.subject="bob";if _,e=other.reviewSnapshot(ctx,r.Workspace,created.Revision);!errors.Is(e,errPermission){t.Fatal(e)}
 if _,e=h.actOnReview(ctx,r.Workspace,q);e!=nil{t.Fatal(e)}
}
func TestReviewSnapshotBudgetAndRevocation(t *testing.T){
 ctx:=context.Background();source:=publishedFixture(t);r:=createPublished(t,source,"blank-type",nil)
 h:=publishedHost{source,allowPublished,nil};s,e:=h.store(r);if e!=nil{t.Fatal(e)}
 x:=revisionIndex{Version:1,Revisions:make([]revisionMeta,maxReviewScan+1)}
 x.Revisions[maxReviewScan].ID=r.Revision
 if v,e:=s.reviewSnapshotLocked(ctx,x,r.Revision,func()bool{return true});!errors.Is(e,errReviewLimit)||len(v.Threads)!=0{t.Fatal(v,e)}
 checks:=0
 if v,e:=s.reviewSnapshot(ctx,r.Revision,func()bool{checks++;return checks<4});!errors.Is(e,errPermission)||len(v.Threads)!=0{t.Fatal(v,e)}
}

func TestScopedReviewWorkflow(t *testing.T){
 ctx:=context.Background();source:=publishedFixture(t);r:=createPublished(t,source,"blank-type",nil)
 h:=publishedHost{source,allowPublished,nil}
 c,closeEditor:=openPublishedPipe(t,func(c net.Conn)error{return h.editor(ctx,r.Workspace,r.Revision,"edit",c)})
 if v:=rpcPublished(t,c,"review.list",map[string]any{});v.Error!="denied"{t.Fatal(v)}
 opened:=rpcPublished(t,c,"open",map[string]any{});if opened.Error!=""{t.Fatal(opened)}
 raw:=opened.Result.(map[string]any)["json"].(string)
 changed:=string(bytes.Replace([]byte(raw),[]byte(`"text":""`),[]byte(`"text":"abc"`),1))
 op,_:=newRevisionID();save:=rpcPublished(t,c,"commit",map[string]any{"base":r.Revision,"operation":op,"json":changed});if save.Error!=""{t.Fatal(save)}
 base:=save.Result.(map[string]any)["revision"].(string)
 op,_=newRevisionID();p:=map[string]any{"base":base,"operation":op,"blockId":r.DocumentID+"-paragraph","from":0,"to":1,"text":"comment"}
 p["author"]="forged";if v:=rpcPublished(t,c,"review.create",p);v.Error!="invalid"{t.Fatal(v)};delete(p,"author")
 v:=rpcPublished(t,c,"review.create",p);if v.Error!=""||v.Result.(map[string]any)["kind"]!="committed"{t.Fatal(v)}
 rev:=v.Result.(map[string]any)["revision"].(string)
 retry:=rpcPublished(t,c,"review.create",p);if retry.Error!=""||retry.Result.(map[string]any)["revision"]!=rev{t.Fatal(retry)}
 listed:=rpcPublished(t,c,"review.list",map[string]any{});if listed.Error!=""||listed.Result.(map[string]any)["Revision"]!=rev{t.Fatal(listed)}
 if v:=rpcPublished(t,c,"review.list",map[string]any{"revision":base});v.Error!="invalid"{t.Fatal(v)}
 op,_=newRevisionID();saved:=rpcPublished(t,c,"commit",map[string]any{"base":rev,"operation":op,"json":changed});if saved.Error!=""||saved.Result.(map[string]any)["kind"]!="committed"{t.Fatal(saved)}
 closeEditor()
 head:=saved.Result.(map[string]any)["revision"].(string)
 view,closeView:=openPublishedPipe(t,func(c net.Conn)error{return h.editor(ctx,r.Workspace,head,"view",c)})
 if v:=rpcPublished(t,view,"open",map[string]any{});v.Error!=""{t.Fatal(v)}
 if v:=rpcPublished(t,view,"review.list",map[string]any{});v.Error!=""{t.Fatal(v)}
 p["base"]=head;p["operation"],_=newRevisionID()
 if v:=rpcPublished(t,view,"review.create",p);v.Error!=""||v.Result.(map[string]any)["kind"]!="denied"{t.Fatal(v)}
 closeView()
}

func TestReviewAnchorProjection(t *testing.T){
 for _,c:=range []struct{name,old,next string;from,to int;exists bool;status string;wantFrom,wantTo int}{
 {"unchanged","alpha beta","alpha beta",6,10,true,"mapped",6,10},
 {"insert-before","alpha beta","new alpha beta",6,10,true,"mapped",10,14},
 {"delete-before","alpha beta","beta",6,10,true,"mapped",0,4},
 {"append","alpha beta","alpha beta!",6,10,true,"mapped",6,10},
 {"replace-inside","alpha beta","alpha best",6,10,true,"changed",0,0},
 {"repeated-text","aaaa","aaa",1,2,true,"changed",0,0},
 {"deleted-cell","cell","",0,4,false,"deleted",0,0},
 {"unicode","A🧪B","XYA🧪B",1,3,true,"mapped",3,5},
 {"invalid-surrogate","A🧪B","A🧪B",2,3,true,"changed",0,0},
 {"split-retained-prefix","alpha beta","alpha",0,4,true,"mapped",0,4},
 {"split-ambiguous-edge","alpha beta","alpha",0,5,true,"changed",0,0},
 {"split-tail","alpha beta","alpha",6,10,true,"changed",0,0},
 }{t.Run(c.name,func(t *testing.T){o,n:=utf16.Encode([]rune(c.old)),utf16.Encode([]rune(c.next));got:=projectAnchor(ReviewAnchorProjection{"mapped","b",c.from,c.to},o,n,c.exists,unchangedAnchorEdges(o,n));if got.Status!=c.status||got.From!=c.wantFrom||got.To!=c.wantTo{t.Fatalf("got %+v",got)};if got.Status!="mapped"&&got.BlockID!=""{t.Fatal("stale ID")};if got.Status=="mapped"&&got.BlockID!="b"{t.Fatal("wrong ID")}})}
 t.Run("no-reattach",func(t *testing.T){a:=ReviewAnchorProjection{Status:"deleted"};n:=utf16.Encode([]rune("new"));if got:=projectAnchor(a,nil,n,true,unchangedAnchorEdges(nil,n));got!=a{t.Fatal(got)}})
}
func TestReviewAnchorHistory(t *testing.T){
 ctx:=context.Background();source:=publishedFixture(t);r:=createPublished(t,source,"blank-type",nil)
 h:=publishedHost{source,allowPublished,nil};s,e:=h.store(r);if e!=nil{t.Fatal(e)}
 data,e:=s.read(ctx,r.Revision);if e!=nil{t.Fatal(e)}
 data=bytes.Replace(data,[]byte(`"text":""`),[]byte(`"text":"alpha beta"`),1)
 op,_:=newRevisionID();base,e:=s.commit(ctx,r.Revision,op,data);if e!=nil{t.Fatal(e)}
 op,_=newRevisionID();block:=r.DocumentID+"-paragraph"
 created,e:=h.createComment(ctx,r.Workspace,CommentRequest{Base:base,Operation:op,BlockID:block,From:6,To:10,Text:"comment"});if e!=nil{t.Fatal(e)}
 data2:=bytes.Replace(data,[]byte("alpha beta"),[]byte("new alpha beta"),1)
 op,_=newRevisionID();shifted,e:=s.commit(ctx,created.Revision,op,data2);if e!=nil{t.Fatal(e)}
 data3:=bytes.Replace(data2,[]byte("new alpha beta"),[]byte("new alpha best"),1)
 op,_=newRevisionID();changed,e:=s.commit(ctx,shifted,op,data3);if e!=nil{t.Fatal(e)}
 op,_=newRevisionID();restored,e:=s.commit(ctx,changed,op,data2);if e!=nil{t.Fatal(e)}
 for _,c:=range []struct{rev,status string;from,to int}{{created.Revision,"mapped",6,10},{shifted,"mapped",10,14},{changed,"changed",0,0},{restored,"changed",0,0}}{
  v,e:=h.reviewSnapshot(ctx,r.Workspace,c.rev);if e!=nil||len(v.Threads)!=1{t.Fatal(v,e)}
  th:=v.Threads[0];if th.AnchorRevision!=base||th.BlockID!=block||th.From!=6||th.To!=10||th.Current.Status!=c.status||th.Current.From!=c.from||th.Current.To!=c.to{t.Fatal(th)}
 }
}

func TestTrackedChangeTransactions(t *testing.T){
 ctx:=context.Background();source:=publishedFixture(t);r:=createPublished(t,source,"blank-type",nil)
 decide:=false;h:=publishedHost{source,func(_ string,a string)bool{return a!="review.decide"||decide},nil};s,e:=h.store(r);if e!=nil{t.Fatal(e)}
 data,e:=s.read(ctx,r.Revision);if e!=nil{t.Fatal(e)}
 data=bytes.Replace(data,[]byte(`"text":""`),[]byte(`"text":"A🧪B"`),1)
 op,_:=newRevisionID();base,e:=s.commit(ctx,r.Revision,op,data);if e!=nil{t.Fatal(e)}
 op,_=newRevisionID();q:=ChangeRequest{Base:base,Operation:op,Kind:"change.propose",BlockID:r.DocumentID+"-paragraph",From:1,To:3,Text:"X"}
 p,e:=h.actOnChange(ctx,r.Workspace,q);if e!=nil{t.Fatal(e)}
 retry,e:=h.actOnChange(ctx,r.Workspace,q);if e!=nil||retry!=p{t.Fatal(retry,e)}
 altered:=q;altered.Text="Y";if _,e=h.actOnChange(ctx,r.Workspace,altered);!errors.Is(e,errConflict){t.Fatal(e)}
 got,e:=s.read(ctx,p.Revision);if e!=nil||!bytes.Equal(got,data){t.Fatal("proposal changed text",e)}
 op,_=newRevisionID();decision:=ChangeRequest{Base:p.Revision,Operation:op,Kind:"change.accept",Proposal:p.Revision}
 if _,e=h.actOnChange(ctx,r.Workspace,decision);!errors.Is(e,errPermission){t.Fatal(e)}
 decide=true
 accepted,e:=h.actOnChange(ctx,r.Workspace,decision);if e!=nil{t.Fatal(e)}
 retry,e=h.actOnChange(ctx,r.Workspace,decision);if e!=nil||retry!=accepted{t.Fatal(retry,e)}
 got,e=s.read(ctx,accepted.Revision);if e!=nil||!bytes.Contains(got,[]byte(`"text":"AXB"`)){t.Fatal(string(got),e)}
 snapshot,e:=h.reviewSnapshot(ctx,r.Workspace,accepted.Revision);if e!=nil||len(snapshot.Proposals)!=1{t.Fatal(snapshot,e)}
 proposal:=snapshot.Proposals[0];if proposal.Author!="alice"||proposal.Outcome!="change.accept"||proposal.Decision==nil||proposal.Decision.Author!="alice"{t.Fatal(proposal)}
 historical,e:=h.reviewSnapshot(ctx,r.Workspace,p.Revision);if e!=nil||len(historical.Proposals)!=1||historical.Proposals[0].Decision!=nil{t.Fatal(historical,e)}
 op,_=newRevisionID();q=ChangeRequest{Base:accepted.Revision,Operation:op,Kind:"change.propose",BlockID:r.DocumentID+"-paragraph",From:0,To:1,Text:""}
 p,e=h.actOnChange(ctx,r.Workspace,q);if e!=nil{t.Fatal(e)}
 op,_=newRevisionID();head,e:=s.commit(ctx,p.Revision,op,got);if e!=nil{t.Fatal(e)}
 op,_=newRevisionID();decision=ChangeRequest{Base:head,Operation:op,Kind:"change.accept",Proposal:p.Revision}
 if _,e=h.actOnChange(ctx,r.Workspace,decision);!errors.Is(e,errConflict){t.Fatal(e)}
 decision.Kind="change.reject";rejected,e:=h.actOnChange(ctx,r.Workspace,decision);if e!=nil{t.Fatal(e)}
 final,e:=s.read(ctx,rejected.Revision);if e!=nil||!bytes.Equal(final,got){t.Fatal("reject modified text",e)}
}

func TestTrackedTextReplacement(t *testing.T){
 const fixture=`{"format":"bento/type","version":1,"docId":"doc","title":"Untitled","page":{"width":816,"height":1056,"marginX":104,"marginTop":104,"marginBottom":104},"body":[{"id":"b","kind":"para","text":"A🧪B"},{"id":"other","kind":"h1","text":"Heading"}],"footnotes":{},"revisions":[],"signatures":{}}`
 for _,c:=range []struct{name,doc,id string;from,to int;replacement,want string;ok bool}{
 {"replace-unicode",fixture,"b",1,3,"X","AXB",true},
 {"insert",fixture,"b",1,1,"X","AX🧪B",true},
 {"delete",fixture,"b",1,3,"","AB",true},
 {"replace-all",fixture,"b",0,4,"","",true},
 {"surrogate-start",fixture,"b",2,3,"X","",false},
 {"surrogate-end",fixture,"b",1,2,"X","",false},
 {"negative",fixture,"b",-1,1,"X","",false},
 {"too-long-range",fixture,"b",0,5,"X","",false},
 {"inverted",fixture,"b",3,1,"X","",false},
 {"no-op",fixture,"b",1,3,"🧪","",false},
 {"missing",fixture,"missing",0,1,"X","",false},
 {"formatted",strings.Replace(fixture,`"text":"A🧪B"`,`"text":"A🧪B","marks":[{"t":"b","from":0,"to":1}]`,1),"b",1,3,"X","",false},
 {"readonly",strings.Replace(fixture,`"title":`,`"readonly":true,"title":`,1),"b",1,3,"X","",false},
 {"oversize",fixture,"b",1,3,strings.Repeat("x",1025),"",false},
 {"invalid-utf8",fixture,"b",1,3,string([]byte{255}),"",false},
 }{t.Run(c.name,func(t *testing.T){out,e:=replaceProposalText([]byte(c.doc),c.id,c.from,c.to,c.replacement);if (e==nil)!=c.ok{t.Fatalf("got error %v",e)};if !c.ok{return};var a,b map[string]any;if json.Unmarshal([]byte(c.doc),&a)!=nil||json.Unmarshal(out,&b)!=nil{t.Fatal("bad JSON")};a["body"].([]any)[0].(map[string]any)["text"]=c.want;if !reflect.DeepEqual(a,b){t.Fatalf("unexpected content %s",out)}})}
}

func TestScopedChangeAcceptanceRequiresReload(t *testing.T){
 ctx:=context.Background();source:=publishedFixture(t);r:=createPublished(t,source,"blank-type",nil)
 h:=publishedHost{source,allowPublished,nil};c,closeEditor:=openPublishedPipe(t,func(c net.Conn)error{return h.editor(ctx,r.Workspace,r.Revision,"edit",c)})
 opened:=rpcPublished(t,c,"open",map[string]any{});if opened.Error!=""{t.Fatal(opened)}
 raw:=opened.Result.(map[string]any)["json"].(string)
 changed:=string(bytes.Replace([]byte(raw),[]byte(`"text":""`),[]byte(`"text":"abc"`),1))
 op,_:=newRevisionID();save:=rpcPublished(t,c,"commit",map[string]any{"base":r.Revision,"operation":op,"json":changed});if save.Error!=""{t.Fatal(save)}
 base:=save.Result.(map[string]any)["revision"].(string)
 op,_=newRevisionID();p:=rpcPublished(t,c,"review.propose",map[string]any{"base":base,"operation":op,"blockId":r.DocumentID+"-paragraph","from":1,"to":2,"text":"X"});if p.Error!=""||p.Result.(map[string]any)["kind"]!="committed"{t.Fatal(p)}
 proposed:=p.Result.(map[string]any)["revision"].(string)
 op,_=newRevisionID();decision:=map[string]any{"base":proposed,"operation":op,"proposal":proposed,"kind":"change.accept"}
 a:=rpcPublished(t,c,"review.decide",decision);if a.Error!=""||a.Result.(map[string]any)["kind"]!="committed"{t.Fatal(a)}
 accepted:=a.Result.(map[string]any)["revision"].(string)
 retry:=rpcPublished(t,c,"review.decide",decision);if retry.Error!=""||retry.Result.(map[string]any)["revision"]!=accepted{t.Fatal(retry)}
 saveOp,_:=newRevisionID();transfer,_:=newRevisionID()
 if v:=rpcPublished(t,c,"commit",map[string]any{"base":accepted,"operation":saveOp,"json":changed});v.Error!=""||v.Result.(map[string]any)["kind"]!="denied"{t.Fatal(v)}
 if v:=rpcPublished(t,c,"commit.begin",map[string]any{"base":accepted,"operation":saveOp,"transfer":transfer,"total":len(changed)});v.Error!=""||v.Result.(map[string]any)["kind"]!="denied"{t.Fatal(v)}
 begin:=rpcPublished(t,c,"open.begin",map[string]any{"transfer":transfer});if begin.Error!=""||begin.Result.(map[string]any)["revision"]!=accepted{t.Fatal(begin)}
 chunk:=rpcPublished(t,c,"open.chunk",map[string]any{"transfer":transfer,"offset":0});if chunk.Error!=""{t.Fatal(chunk)}
 data,e:=base64.StdEncoding.DecodeString(chunk.Result.(map[string]any)["data"].(string));if e!=nil||!bytes.Contains(data,[]byte(`"text":"aXc"`)){t.Fatal("accepted content not reloaded",e)}
 if v:=rpcPublished(t,c,"open.finish",map[string]any{"transfer":transfer});v.Error!=""||v.Result!="opened"{t.Fatal(v)}
 if v:=rpcPublished(t,c,"commit",map[string]any{"base":accepted,"operation":saveOp,"json":string(data)});v.Error!=""||v.Result.(map[string]any)["kind"]!="committed"{t.Fatal(v)}
 closeEditor()
}
