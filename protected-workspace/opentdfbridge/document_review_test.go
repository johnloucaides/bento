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
