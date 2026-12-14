//go:build linux

package opentdfbridge

import (
 "context"
 "encoding/json"
 "time"
 "unicode/utf16"
 "unicode/utf8"
)

// This first review slice is a broker-only event over an immutable revision.
// It deliberately does NOT admit renderer-authored review metadata into the
// document JSON. Author is the sealed envelope Subject, never a request field.
type CommentRequest struct {
 Base, Operation, BlockID string
 From, To int
 Text string
}
type reviewEvent struct {
 Kind, BlockID string
 From, To int
 Text, At string
}
type CommentReceipt struct {
 Revision, Operation string
}
func validCommentRequest(q CommentRequest) bool {
 return revisionID(q.Base)&&revisionID(q.Operation)&&textID.MatchString(q.BlockID)&&q.From>=0&&q.To>q.From&&q.To<=100000&&len(q.Text)>0&&len(q.Text)<=1024&&utf8.ValidString(q.Text)
}
func validReviewEvent(r *reviewEvent) bool {
 if r==nil{return true}
 if r.Kind!="comment.create"||!textID.MatchString(r.BlockID)||r.From<0||r.To<=r.From||r.To>100000||len(r.Text)==0||len(r.Text)>1024||!utf8.ValidString(r.Text){return false}
 _,e:=time.Parse(time.RFC3339Nano,r.At);return e==nil
}
func reviewAnchor(data []byte,q CommentRequest) bool {
 _,ro,e:=textProfile(data);if e!=nil||ro{return false}
 var doc struct{Body []struct{ID,Text string}}
 if json.Unmarshal(data,&doc)!=nil{return false}
 for _,b:=range doc.Body{
  if b.ID!=q.BlockID{continue}
  units:=utf16.Encode([]rune(b.Text))
  if q.From<0||q.To<=q.From||q.To>len(units){return false}
  // A selection cannot cut a surrogate pair in half.
  boundary:=func(n int)bool{return n==0||n==len(units)||!(units[n]>=0xDC00&&units[n]<=0xDFFF)}
  return boundary(q.From)&&boundary(q.To)
 }
 return false
}
func sameComment(r *reviewEvent,q CommentRequest)bool{
 return r!=nil&&r.Kind=="comment.create"&&r.BlockID==q.BlockID&&r.From==q.From&&r.To==q.To&&r.Text==q.Text&&validReviewEvent(r)
}
// Comment and unchanged document bytes share one encrypted revision envelope.
// The index is the only commit point. Review events remain in immutable
// ancestry, even if a later ordinary edit removes the original block.
// Anchor is to Parent, not to a mutable offset in a later revision.
func(s *revisionStore) createComment(ctx context.Context,q CommentRequest,permit func()bool)(CommentReceipt,error){
 var empty CommentReceipt
 authorized:=func()bool{return permit!=nil&&permit()&&s.allow(false)&&s.allow(true)&&ctx.Err()==nil}
 if !authorized(){return empty,errPermission}
 if !validCommentRequest(q){return empty,errRevision}
 unlock,e:=s.lock(ctx);if e!=nil{return empty,e};defer unlock()
 x,e:=s.index();if e!=nil{return empty,e}
 for _,m:=range x.Revisions{
  if m.Operation!=q.Operation{continue}
  r,e:=s.load(ctx,m);if e!=nil{return empty,e};defer clear(r.Data)
  if r.Subject!=s.subject||m.Parent!=q.Base||!sameComment(r.Review,q){return empty,errConflict}
  if !authorized(){return empty,errPermission};if e=syncDirectory(s.dir);e!=nil{return empty,e};if !authorized(){return empty,errPermission}
  return CommentReceipt{Revision:m.ID,Operation:q.Operation},nil
 }
 if x.Head!=q.Base||len(x.Revisions)==0{return empty,errConflict}
 r,e:=s.load(ctx,x.Revisions[len(x.Revisions)-1]);if e!=nil{return empty,e};defer clear(r.Data)
 if !authorized(){return empty,errPermission}
 if !reviewAnchor(r.Data,q){return empty,errRevision}
 event:=&reviewEvent{Kind:"comment.create",BlockID:q.BlockID,From:q.From,To:q.To,Text:q.Text,At:time.Now().UTC().Format(time.RFC3339Nano)}
 rev,e:=s.publishRevisionLocked(ctx,x,q.Base,q.Operation,r.Data,event,authorized)
 if e!=nil{return empty,e};if !authorized(){return empty,errPermission}
 return CommentReceipt{Revision:rev,Operation:q.Operation},nil
}

// Trusted supervisor entry only. No renderer RPC in this slice. Workspace
// selection is host-owned; the registry remains owner-only in this preview.
func(h publishedHost) createComment(ctx context.Context,workspace string,q CommentRequest)(CommentReceipt,error){
 var empty CommentReceipt
 permit:=func()bool{return h.allowed(workspace,"review")&&h.allowed(workspace,"write")}
 if !permit(){return empty,errPermission}
 r,e:=h.lookup(ctx,workspace);if e!=nil{return empty,e}
 s,e:=h.store(r);if e!=nil{return empty,e}
 if _,e=boundHead(ctx,s,r);e!=nil{return empty,e}
 return s.createComment(ctx,q,permit)
}
func(s *PublishedSession) CreateComment(ctx context.Context,workspace string,q CommentRequest)(CommentReceipt,error){
 if s==nil{return CommentReceipt{},errPermission}
 return s.host.createComment(ctx,workspace,q)
}
