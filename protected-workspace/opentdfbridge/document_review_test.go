//go:build linux

package opentdfbridge

import (
 "bytes"
 "context"
 "errors"
 "testing"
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
