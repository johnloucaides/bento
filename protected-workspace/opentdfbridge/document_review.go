//go:build linux

package opentdfbridge

import (
 "context"
 "bytes"
 "encoding/json"
 "errors"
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
 Thread string `json:"Thread,omitempty"`
 From, To int
 Text, At string
}
type CommentReceipt struct {
 Revision, Operation string
}
func validCommentRequest(q CommentRequest) bool {
 return revisionID(q.Base)&&revisionID(q.Operation)&&textID.MatchString(q.BlockID)&&q.From>=0&&q.To>q.From&&q.To<=100000&&len(q.Text)>0&&len(q.Text)<=1024&&utf8.ValidString(q.Text)
}
func validReviewText(text string)bool{return len(text)>0&&len(text)<=1024&&utf8.ValidString(text)}
func validReviewEvent(r *reviewEvent) bool {
 if r==nil{return true}
 _,e:=time.Parse(time.RFC3339Nano,r.At);if e!=nil{return false}
 switch r.Kind{
 case "change.propose":return r.Thread==""&&textID.MatchString(r.BlockID)&&r.From>=0&&r.To>=r.From&&r.To<=100000&&len(r.Text)<=1024&&utf8.ValidString(r.Text)&&(r.From!=r.To||r.Text!="")
 case "change.accept","change.reject":return revisionID(r.Thread)&&r.BlockID==""&&r.From==0&&r.To==0&&r.Text==""
 case "comment.create":return r.Thread==""&&textID.MatchString(r.BlockID)&&r.From>=0&&r.To>r.From&&r.To<=100000&&validReviewText(r.Text)
 case "comment.reply":return revisionID(r.Thread)&&r.BlockID==""&&r.From==0&&r.To==0&&validReviewText(r.Text)
 case "comment.resolve":return revisionID(r.Thread)&&r.BlockID==""&&r.From==0&&r.To==0&&r.Text==""
 default:return false
 }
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
 snapshot,e:=s.reviewSnapshotLocked(ctx,x,q.Base,authorized);if e!=nil{return empty,e}
 if len(x.Revisions)>=maxReviewScan||snapshot.scannedBytes+len(r.Data)>maxReviewBytes{return empty,errReviewLimit}
 event:=&reviewEvent{Kind:"comment.create",BlockID:q.BlockID,From:q.From,To:q.To,Text:q.Text,At:time.Now().UTC().Format(time.RFC3339Nano)}
 rev,e:=s.publishRevisionLocked(ctx,x,q.Base,q.Operation,r.Data,event,authorized)
 if e!=nil{return empty,e};if !authorized(){return empty,errPermission}
 return CommentReceipt{Revision:rev,Operation:q.Operation},nil
}


// The preview uses a bounded authenticated ancestry scan, not a plaintext
// comment index. Exceeding either budget returns no partial history.
const maxReviewScan = 512
const maxReviewBytes = 64*1024*1024
var errReviewLimit=errors.New("review history exceeds preview scan budget")

type ReviewMessage struct {
 Revision, Operation, Author, At, Text string
}
type ReviewResolution struct {
 Revision, Operation, Author, At string
}
// A projection is derived from authenticated snapshots, never persisted as a
// replacement of the original anchor. Once ambiguous or deleted, do not
// silently reattach to a later matching phrase or reused block ID.
type ReviewAnchorProjection struct {
 Status, BlockID string
 From, To int
}
type reviewTextBlocks map[string][]uint16
func readReviewBlocks(data []byte)(reviewTextBlocks,error){
 if _,_,e:=textProfile(data);e!=nil{return nil,errRevision}
 var doc struct{Body []struct{ID,Text string}}
 if json.Unmarshal(data,&doc)!=nil{return nil,errRevision}
 out:=make(reviewTextBlocks,len(doc.Body))
 for _,b:=range doc.Body{out[b.ID]=utf16.Encode([]rune(b.Text))}
 return out,nil
}
func anchorBoundary(text []uint16,n int)bool{
 return n>=0&&n<=len(text)&&(n==0||n==len(text)||text[n]<0xDC00||text[n]>0xDFFF)
}
// Compute the definitely unchanged edges across all minimal single-span
// replacements. Overlapping prefix/suffix matches indicate repeated-text
// ambiguity; exclude the overlap rather than choosing an arbitrary alignment.
// This is conservative snapshot inference, not a proof of editing intent.
type anchorEdges struct{prefix,suffix,delta int;identical bool}
func unchangedAnchorEdges(old,next []uint16)anchorEdges{
 limit:=min(len(old),len(next));p,z:=0,0
 for p<limit&&old[p]==next[p]{p++}
 if p==len(old)&&p==len(next){return anchorEdges{identical:true}}
 for z<limit&&old[len(old)-1-z]==next[len(next)-1-z]{z++}
 return anchorEdges{prefix:min(p,limit-z),suffix:min(z,limit-p),delta:len(next)-len(old)}
}
func projectAnchor(a ReviewAnchorProjection,old,next []uint16,exists bool,e anchorEdges)ReviewAnchorProjection{
 if a.Status!="mapped"{return a}
 if !exists{return ReviewAnchorProjection{Status:"deleted"}}
 if !anchorBoundary(old,a.From)||!anchorBoundary(old,a.To)||a.From>=a.To{return ReviewAnchorProjection{Status:"changed"}}
 if e.identical{return a}
 if a.To<=e.prefix{
  // The prefix is unchanged and the offset is unchanged.
 }else if a.From>=len(old)-e.suffix{
  a.From+=e.delta;a.To+=e.delta
 }else{return ReviewAnchorProjection{Status:"changed"}}
 if !anchorBoundary(next,a.From)||!anchorBoundary(next,a.To)||a.From>=a.To{return ReviewAnchorProjection{Status:"changed"}}
 return a
}
func advanceReviewAnchors(threads []ReviewThread,old,next reviewTextBlocks){
 edges:=map[string]anchorEdges{}
 for i:=range threads{
  a:=threads[i].Current;if a.Status!="mapped"{continue}
  before,ok:=old[a.BlockID];after,exists:=next[a.BlockID]
  if !ok{threads[i].Current=ReviewAnchorProjection{Status:"changed"};continue}
  e,computed:=edges[a.BlockID];if !computed&&exists{e=unchangedAnchorEdges(before,after);edges[a.BlockID]=e}
  threads[i].Current=projectAnchor(a,before,after,exists,e)
 }
}

type ReviewThread struct {
 ID, AnchorRevision, BlockID string
 From, To int
 Messages []ReviewMessage
 Resolution *ReviewResolution
 Current ReviewAnchorProjection
}
type ChangeProposal struct {
 ID, Base, BlockID, Author, At, Replacement string
 From, To int
 Stale bool
 Decision *ReviewResolution
 Outcome string
}
type ReviewSnapshot struct {
 Revision string
 Threads []ReviewThread
 Proposals []ChangeProposal
 scannedBytes int
}
type ReviewActionRequest struct {
 Base, Operation, Thread, Kind, Text string
}
func validReviewAction(q ReviewActionRequest)bool{
 return revisionID(q.Base)&&revisionID(q.Operation)&&revisionID(q.Thread)&&
 ((q.Kind=="comment.reply"&&validReviewText(q.Text))||(q.Kind=="comment.resolve"&&q.Text==""))
}
func sameReviewAction(r *reviewEvent,q ReviewActionRequest)bool{
 return r!=nil&&r.Kind==q.Kind&&r.Thread==q.Thread&&r.Text==q.Text&&validReviewEvent(r)
}
// Called only with the workspace revision lock held. Build the thread state
// at the exact requested historical revision, never from its descendants.
func(s *revisionStore) reviewSnapshotLocked(ctx context.Context,x revisionIndex,target string,permit func()bool)(ReviewSnapshot,error){
 var empty ReviewSnapshot
 authorized:=func()bool{return ctx.Err()==nil&&permit!=nil&&permit()&&s.allow(false)}
 if !authorized(){return empty,errPermission}
 end:=-1
 for i,m:=range x.Revisions{if m.ID==target{end=i;break}}
 if end<0{return empty,errRevision}
 if end+1>maxReviewScan{return empty,errReviewLimit}
 result:=ReviewSnapshot{Revision:target,Threads:[]ReviewThread{},Proposals:[]ChangeProposal{}}
 positions:=map[string]int{};proposalPositions:=map[string]int{};total:=0
 var previous reviewTextBlocks
 for i:=0;i<=end;i++{
  if !authorized(){return empty,errPermission}
  m:=x.Revisions[i];r,e:=s.load(ctx,m);if e!=nil{return empty,e}
  total+=len(r.Data)
  if total>maxReviewBytes{clear(r.Data);return empty,errReviewLimit}
  blocks,e:=readReviewBlocks(r.Data);clear(r.Data);if e!=nil{return empty,e}
  if !authorized(){return empty,errPermission}
  advanceReviewAnchors(result.Threads,previous,blocks)
  prior:=previous;previous=blocks
  if r.Review==nil{for j:=range result.Proposals{if result.Proposals[j].Decision==nil{result.Proposals[j].Stale=true}};continue}
  event:=r.Review
  message:=ReviewMessage{Revision:m.ID,Operation:m.Operation,Author:r.Subject,At:event.At,Text:event.Text}
  switch event.Kind{
  case "change.propose":
   old,ok:=prior[event.BlockID]
   if !ok||!anchorBoundary(old,event.From)||!anchorBoundary(old,event.To)||event.From>event.To{return empty,errRevision}
   proposalPositions[m.ID]=len(result.Proposals)
   result.Proposals=append(result.Proposals,ChangeProposal{ID:m.ID,Base:m.Parent,BlockID:event.BlockID,Author:r.Subject,At:event.At,Replacement:event.Text,From:event.From,To:event.To})
  case "change.accept","change.reject":
   pos,ok:=proposalPositions[event.Thread];if !ok{return empty,errRevision}
   p:=&result.Proposals[pos];if p.Decision!=nil||(event.Kind=="change.accept"&&p.Stale){return empty,errRevision}
   p.Decision=&ReviewResolution{Revision:m.ID,Operation:m.Operation,Author:r.Subject,At:event.At};p.Outcome=event.Kind
   if event.Kind=="change.accept"{for j:=range result.Proposals{if result.Proposals[j].Decision==nil{result.Proposals[j].Stale=true}}}
  case "comment.create":
   old,ok:=prior[event.BlockID];next,exists:=blocks[event.BlockID]
   if !ok||!anchorBoundary(old,event.From)||!anchorBoundary(old,event.To)||event.From>=event.To{return empty,errRevision}
   anchor:=ReviewAnchorProjection{Status:"mapped",BlockID:event.BlockID,From:event.From,To:event.To}
   anchor=projectAnchor(anchor,old,next,exists,unchangedAnchorEdges(old,next))
   positions[m.ID]=len(result.Threads)
   result.Threads=append(result.Threads,ReviewThread{ID:m.ID,AnchorRevision:m.Parent,BlockID:event.BlockID,From:event.From,To:event.To,Messages:[]ReviewMessage{message},Current:anchor})
  case "comment.reply","comment.resolve":
   pos,ok:=positions[event.Thread];if !ok{return empty,errRevision}
   t:=&result.Threads[pos];if t.Resolution!=nil{return empty,errRevision}
   if event.Kind=="comment.reply"{t.Messages=append(t.Messages,message)}else{t.Resolution=&ReviewResolution{Revision:m.ID,Operation:m.Operation,Author:r.Subject,At:event.At}}
  default:return empty,errRevision
  }
 }
 if !authorized(){return empty,errPermission}
 result.scannedBytes=total
 return result,nil
}
func(s *revisionStore) reviewSnapshot(ctx context.Context,target string,permit func()bool)(ReviewSnapshot,error){
 if !revisionID(target){return ReviewSnapshot{},errRevision}
 if permit==nil||!permit()||!s.allow(false){return ReviewSnapshot{},errPermission}
 unlock,e:=s.lock(ctx);if e!=nil{return ReviewSnapshot{},e};defer unlock()
 x,e:=s.index();if e!=nil{return ReviewSnapshot{},e}
 return s.reviewSnapshotLocked(ctx,x,target,permit)
}
// Reply and resolution append an event; they cannot replace the original
// anchor or author. The broker checks target state under the revision lock.
func(s *revisionStore) actOnReview(ctx context.Context,q ReviewActionRequest,permit func()bool)(CommentReceipt,error){
 var empty CommentReceipt
 authorized:=func()bool{return permit!=nil&&permit()&&s.allow(false)&&s.allow(true)&&ctx.Err()==nil}
 if !authorized(){return empty,errPermission}
 if !validReviewAction(q){return empty,errRevision}
 unlock,e:=s.lock(ctx);if e!=nil{return empty,e};defer unlock()
 x,e:=s.index();if e!=nil{return empty,e}
 for _,m:=range x.Revisions{
  if m.Operation!=q.Operation{continue}
  r,e:=s.load(ctx,m);if e!=nil{return empty,e};defer clear(r.Data)
  if r.Subject!=s.subject||m.Parent!=q.Base||!sameReviewAction(r.Review,q){return empty,errConflict}
  if !authorized(){return empty,errPermission};if e=syncDirectory(s.dir);e!=nil{return empty,e};if !authorized(){return empty,errPermission}
  return CommentReceipt{Revision:m.ID,Operation:q.Operation},nil
 }
 if x.Head!=q.Base||len(x.Revisions)==0{return empty,errConflict}
 snapshot,e:=s.reviewSnapshotLocked(ctx,x,q.Base,authorized);if e!=nil{return empty,e}
 found:=false
 for _,t:=range snapshot.Threads{if t.ID==q.Thread{if t.Resolution!=nil{return empty,errConflict};found=true;break}}
 if !found{return empty,errRevision}
 r,e:=s.load(ctx,x.Revisions[len(x.Revisions)-1]);if e!=nil{return empty,e};defer clear(r.Data)
 if _,ro,e:=textProfile(r.Data);e!=nil||ro{return empty,errRevision}
 if len(x.Revisions)>=maxReviewScan||snapshot.scannedBytes+len(r.Data)>maxReviewBytes{return empty,errReviewLimit}
 if !authorized(){return empty,errPermission}
 event:=&reviewEvent{Kind:q.Kind,Thread:q.Thread,Text:q.Text,At:time.Now().UTC().Format(time.RFC3339Nano)}
 rev,e:=s.publishRevisionLocked(ctx,x,q.Base,q.Operation,r.Data,event,authorized)
 if e!=nil{return empty,e};if !authorized(){return empty,errPermission}
 return CommentReceipt{Revision:rev,Operation:q.Operation},nil
}

// Tracked changes are proposals, not renderer-supplied insertion/deletion
// marks. Slice 6a accepts only plain-text blocks/cells without formatting.
// Insertion, deletion and replacement share a bounded UTF-16 range.
type ChangeRequest struct {
 Base, Operation, Kind, BlockID, Proposal, Text string
 From, To int
}
func validChange(q ChangeRequest)bool{
 if !revisionID(q.Base)||!revisionID(q.Operation){return false}
 switch q.Kind{
 case "change.propose":return q.Proposal==""&&textID.MatchString(q.BlockID)&&q.From>=0&&q.To>=q.From&&q.To<=100000&&len(q.Text)<=1024&&utf8.ValidString(q.Text)&&(q.From!=q.To||q.Text!="")
 case "change.accept","change.reject":return revisionID(q.Proposal)&&q.BlockID==""&&q.From==0&&q.To==0&&q.Text==""
 default:return false
 }
}
// Preserve all fields except the selected block's text. Refuse marks rather
// than silently changing formatting; formatting-aware edits are a later gate.
func replaceProposalText(data []byte,blockID string,from,to int,replacement string)([]byte,error){
 _,ro,e:=textProfile(data);if e!=nil||ro{return nil,errRevision}
 var doc map[string]json.RawMessage
 if json.Unmarshal(data,&doc)!=nil{return nil,errRevision}
 var body []json.RawMessage
 if json.Unmarshal(doc["body"],&body)!=nil{return nil,errRevision}
 for i,raw:=range body{
  var b map[string]json.RawMessage
  if json.Unmarshal(raw,&b)!=nil{return nil,errRevision}
  var id,text string
  if json.Unmarshal(b["id"],&id)!=nil{return nil,errRevision}
  if id!=blockID{continue}
  if b["marks"]!=nil||b["textStyles"]!=nil||json.Unmarshal(b["text"],&text)!=nil||!utf8.ValidString(replacement)||len(replacement)>1024{return nil,errRevision}
  units:=utf16.Encode([]rune(text))
  if !anchorBoundary(units,from)||!anchorBoundary(units,to)||from>to{return nil,errRevision}
  next:=string(utf16.Decode(units[:from]))+replacement+string(utf16.Decode(units[to:]))
  if next==text{return nil,errRevision}
  b["text"],e=json.Marshal(next);if e!=nil{return nil,e}
  body[i],e=json.Marshal(b);if e!=nil{return nil,e}
  doc["body"],e=json.Marshal(body);if e!=nil{return nil,e}
  out,e:=json.Marshal(doc);if e!=nil{return nil,e}
  if _,_,e=textProfile(out);e!=nil{clear(out);return nil,errRevision}
  return out,nil
 }
 return nil,errRevision
}
func sameChange(r *reviewEvent,q ChangeRequest)bool{
 return r!=nil&&r.Kind==q.Kind&&r.Thread==q.Proposal&&r.BlockID==q.BlockID&&r.From==q.From&&r.To==q.To&&r.Text==q.Text&&validReviewEvent(r)
}
func(s *revisionStore) actOnChange(ctx context.Context,q ChangeRequest,permit func()bool)(CommentReceipt,error){
 var empty CommentReceipt
 authorized:=func()bool{return permit!=nil&&permit()&&s.allow(false)&&s.allow(true)&&ctx.Err()==nil}
 if !authorized(){return empty,errPermission}
 if !validChange(q){return empty,errRevision}
 unlock,e:=s.lock(ctx);if e!=nil{return empty,e};defer unlock()
 x,e:=s.index();if e!=nil{return empty,e}
 for _,m:=range x.Revisions{
  if m.Operation!=q.Operation{continue}
  r,e:=s.load(ctx,m);if e!=nil{return empty,e};defer clear(r.Data)
  if r.Subject!=s.subject||m.Parent!=q.Base||!sameChange(r.Review,q){return empty,errConflict}
  if !authorized(){return empty,errPermission};if e=syncDirectory(s.dir);e!=nil{return empty,e};if !authorized(){return empty,errPermission}
  return CommentReceipt{Revision:m.ID,Operation:q.Operation},nil
 }
 if x.Head!=q.Base||len(x.Revisions)==0{return empty,errConflict}
 snapshot,e:=s.reviewSnapshotLocked(ctx,x,q.Base,authorized);if e!=nil{return empty,e}
 r,e:=s.load(ctx,x.Revisions[len(x.Revisions)-1]);if e!=nil{return empty,e};defer clear(r.Data)
 if _,ro,e:=textProfile(r.Data);e!=nil||ro{return empty,errRevision}
 data:=r.Data
 if q.Kind=="change.propose"{
  candidate,e:=replaceProposalText(data,q.BlockID,q.From,q.To,q.Text);if e!=nil{return empty,e};clear(candidate)
 }else{
  var p *ChangeProposal
  for i:=range snapshot.Proposals{if snapshot.Proposals[i].ID==q.Proposal{p=&snapshot.Proposals[i];break}}
  if p==nil{return empty,errRevision}
  if p.Decision!=nil{return empty,errConflict}
  if q.Kind=="change.accept"{
   if p.Stale{return empty,errConflict}
   data,e=replaceProposalText(r.Data,p.BlockID,p.From,p.To,p.Replacement);if e!=nil{return empty,e};defer clear(data)
   // A decision is the only change event that may modify the document.
   if bytes.Equal(data,r.Data){return empty,errRevision}
  }
 }
 if len(x.Revisions)>=maxReviewScan||snapshot.scannedBytes+len(data)>maxReviewBytes{return empty,errReviewLimit}
 if !authorized(){return empty,errPermission}
 event:=&reviewEvent{Kind:q.Kind,Thread:q.Proposal,BlockID:q.BlockID,From:q.From,To:q.To,Text:q.Text,At:time.Now().UTC().Format(time.RFC3339Nano)}
 rev,e:=s.publishRevisionLocked(ctx,x,q.Base,q.Operation,data,event,authorized)
 if e!=nil{return empty,e};if !authorized(){return empty,errPermission}
 return CommentReceipt{Revision:rev,Operation:q.Operation},nil
}
