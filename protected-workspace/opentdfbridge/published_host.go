//go:build linux

package opentdfbridge

import (
 "context"
 "io"
 "path/filepath"
)

// The registry is owner-only for this preview. A separate host policy gates
// metadata, read, write and inspect; create permission is not consulted here.
// Neither a published receipt nor a catalog launch proves KAS entitlement.
type PublishedLaunch struct { Workspace, Revision, DocumentID, Mode, Format string }
type publishedHost struct {
 registry creationService
 policy func(workspace, action string) bool
 launch func(context.Context, PublishedLaunch) error
}
func(h publishedHost) allowed(id,action string)bool{
 return h.registry.valid()&&revisionID(id)&&h.policy!=nil&&h.policy(id,"metadata")&&h.policy(id,"read")&&(action=="read"||h.policy(id,action))
}
func(h publishedHost) records(ctx context.Context)(map[string]CreationReceipt,error){
 rows,e:=h.registry.published(ctx);if e!=nil{return nil,e};out:=make(map[string]CreationReceipt,len(rows))
 for _,r:=range rows{if _,ok:=out[r.Workspace];ok{return nil,errCreation};out[r.Workspace]=r};return out,nil
}
func(h publishedHost) lookup(ctx context.Context,id string)(CreationReceipt,error){
 if !h.allowed(id,"read"){return CreationReceipt{},errPermission};rows,e:=h.records(ctx);if e!=nil{return CreationReceipt{},e};r,ok:=rows[id];if !ok||!h.allowed(id,"read"){return CreationReceipt{},errPermission};return r,nil
}
func(h publishedHost) store(r CreationReceipt)(*revisionStore,error){
 if !h.allowed(r.Workspace,"read")||!privateDirectory(filepath.Join(h.registry.root,r.Workspace)){return nil,errPermission}
 return openRevisionPersistence(h.registry.root,r.Workspace,h.registry.subject,h.registry.cipher,func(w bool)bool{if w{return h.allowed(r.Workspace,"write")};return h.allowed(r.Workspace,"read")})
}
// Bind the registry's initial receipt to the actual linear revision index;
// do not list a missing, empty or substituted index as a new workspace.
func boundHead(ctx context.Context,s *revisionStore,r CreationReceipt)(string,error){
 if e:=s.authorized(ctx,false);e!=nil{return "",e};unlock,e:=s.lock(ctx);if e!=nil{return "",e};defer unlock();x,e:=s.index();if e!=nil{return "",e}
 if len(x.Revisions)==0||x.Revisions[0].ID!=r.Revision||x.Revisions[0].Operation!=r.Operation||!revisionID(x.Head){return "",errCreation};if e=s.authorized(ctx,false);e!=nil{return "",e};return x.Head,nil
}
func(h publishedHost) selectWorkspace(ctx context.Context,id,revision,mode string)(*revisionStore,PublishedLaunch,error){
 var empty PublishedLaunch
 if !revisionID(revision)||(mode!="view"&&mode!="edit"){return nil,empty,errPermission};action:="read";if mode=="edit"{action="write"};if !h.allowed(id,action){return nil,empty,errPermission}
 r,e:=h.lookup(ctx,id);if e!=nil{return nil,empty,e};s,e:=h.store(r);if e!=nil{return nil,empty,e};head,e:=boundHead(ctx,s,r);if e!=nil{return nil,empty,e};if head!=revision{return nil,empty,errConflict};if !h.allowed(id,action){return nil,empty,errPermission};b,e:=s.read(ctx,revision);if e!=nil{return nil,empty,e};defer clear(b);doc,_,e:=documentIdentity(b);if e!=nil||doc!=r.DocumentID{return nil,empty,errCreation};format:=documentFormat(b);record,e:=h.registry.record(r.Operation);if e!=nil||(record.Format!=""&&record.Format!=format){return nil,empty,errCreation};if !h.allowed(id,action){return nil,empty,errPermission};return s,PublishedLaunch{id,revision,r.DocumentID,mode,format},nil
}
func(h publishedHost) catalog()hostCatalog{
 var rows map[string]CreationReceipt
 return hostCatalog{registry:func(ctx context.Context)([]CatalogRecord,error){var e error;rows,e=h.records(ctx);if e!=nil{return nil,e};out:=[]CatalogRecord{};for id:=range rows{if h.allowed(id,"read"){out=append(out,CatalogRecord{ID:id,Title:"Workspace "+id})}};return out,nil},allow:func(id string,w bool)bool{if w{return h.allowed(id,"write")};return h.allowed(id,"read")},head:func(ctx context.Context,id string)(string,error){r,ok:=rows[id];if !ok{return "",errPermission};s,e:=h.store(r);if e!=nil{return "",e};return boundHead(ctx,s,r)},launch:func(ctx context.Context,id,rev,mode string)error{if h.launch==nil{return errPermission};_,request,e:=h.selectWorkspace(ctx,id,rev,mode);if e!=nil{return e};return h.launch(ctx,request)}}
}
func(h publishedHost) List(ctx context.Context,q string,c *string,n int)(CatalogPage,error){page,e:=h.catalog().list(ctx,q,c,n);if e!=nil{return CatalogPage{},e};rows,e:=h.records(ctx);if e!=nil{return CatalogPage{},e};for i:=range page.Entries{row:=&page.Entries[i];r,ok:=rows[row.ID];if !ok||!h.allowed(row.ID,"read"){return CatalogPage{},errPermission};record,e:=h.registry.record(r.Operation);if e!=nil{return CatalogPage{},e};switch record.Format{case "bento/type","bento/slides":row.Format=record.Format;case "":if record.Kind=="blank-type"{row.Format="bento/type"}else if record.Kind=="blank"{row.Format="bento/slides"};default:return CatalogPage{},errCreation};if !h.allowed(row.ID,"read")||(row.CanEdit&&!h.allowed(row.ID,"write")){return CatalogPage{},errPermission}};return page,nil}
func(h publishedHost) Launch(ctx context.Context,id,rev,mode string)(string,error){return h.catalog().open(ctx,id,rev,mode)}
type publishedRevisions struct{s *revisionStore}
func(r publishedRevisions)Read(ctx context.Context,id string)([]byte,error){return r.s.read(ctx,id)}
func(r publishedRevisions)Commit(ctx context.Context,base,op string,b []byte)(string,error){return r.s.commit(ctx,base,op,b)}
func(h publishedHost) editor(ctx context.Context,id,rev,mode string,conn io.ReadWriteCloser)error{
 s,request,e:=h.selectWorkspace(ctx,id,rev,mode);if e!=nil{_ = conn.Close();return e}
 editor:=&editorChannel{revisions:publishedRevisions{s},revision:rev,documentID:request.DocumentID,mode:mode,format:request.Format,allow:s.allow}
 if request.Format=="bento/type"{
  editor.review=&scopedReview{
   list:func(ctx context.Context,rev string)(ReviewSnapshot,error){return h.reviewSnapshot(ctx,id,rev)},
   create:func(ctx context.Context,q CommentRequest)(CommentReceipt,error){return h.createComment(ctx,id,q)},
   act:func(ctx context.Context,q ReviewActionRequest)(CommentReceipt,error){return h.actOnReview(ctx,id,q)},
   change:func(ctx context.Context,q ChangeRequest)(CommentReceipt,error){return h.actOnChange(ctx,id,q)},
  }
 }
 return serveScoped(ctx,conn,nil,editor,nil)
}
func(h publishedHost) inventory(ctx context.Context,id,rev string)(*InventorySnapshot,error){
 if !h.allowed(id,"inspect"){return nil,errPermission};s,request,e:=h.selectWorkspace(ctx,id,rev,"view");if e!=nil{return nil,e}
 read:=func(ctx context.Context,revision string)([]byte,error){b,e:=s.read(ctx,revision);if e!=nil{return nil,e};doc,_,e:=documentIdentity(b);if e!=nil||doc!=request.DocumentID{clear(b);return nil,errCreation};return b,nil}
 return newInventorySnapshot(ctx,rev,read,func()bool{return h.allowed(id,"inspect")})
}

// Trusted supervisor entry only. No renderer RPC in this slice. Workspace
// selection is host-owned; the registry remains owner-only in this preview.
func(h publishedHost) createComment(ctx context.Context,workspace string,q CommentRequest)(CommentReceipt,error){
 var empty CommentReceipt
 permit:=func()bool{return h.allowed(workspace,"review.read")&&h.allowed(workspace,"review")&&h.allowed(workspace,"write")}
 if !permit(){return empty,errPermission}
 r,e:=h.lookup(ctx,workspace);if e!=nil{return empty,e}
 s,e:=h.store(r);if e!=nil{return empty,e}
 if _,e=boundHead(ctx,s,r);e!=nil{return empty,e}
 return s.createComment(ctx,q,permit)
}

func(h publishedHost) reviewSnapshot(ctx context.Context,workspace,revision string)(ReviewSnapshot,error){
 permit:=func()bool{return h.allowed(workspace,"review.read")}
 if !permit(){return ReviewSnapshot{},errPermission}
 r,e:=h.lookup(ctx,workspace);if e!=nil{return ReviewSnapshot{},e}
 s,e:=h.store(r);if e!=nil{return ReviewSnapshot{},e}
 if _,e=boundHead(ctx,s,r);e!=nil{return ReviewSnapshot{},e}
 return s.reviewSnapshot(ctx,revision,permit)
}
func(h publishedHost) actOnReview(ctx context.Context,workspace string,q ReviewActionRequest)(CommentReceipt,error){
 permit:=func()bool{return h.allowed(workspace,"review.read")&&h.allowed(workspace,"review")&&h.allowed(workspace,"write")&&(q.Kind!="comment.resolve"||h.allowed(workspace,"review.resolve"))}
 if !permit(){return CommentReceipt{},errPermission}
 r,e:=h.lookup(ctx,workspace);if e!=nil{return CommentReceipt{},e}
 s,e:=h.store(r);if e!=nil{return CommentReceipt{},e}
 if _,e=boundHead(ctx,s,r);e!=nil{return CommentReceipt{},e}
 return s.actOnReview(ctx,q,permit)
}

func(h publishedHost) actOnChange(ctx context.Context,workspace string,q ChangeRequest)(CommentReceipt,error){
 if !validChange(q){return CommentReceipt{},errRevision}
 permit:=func()bool{
  action:="review.propose";if q.Kind!="change.propose"{action="review.decide"}
  return h.allowed(workspace,"review.read")&&h.allowed(workspace,"write")&&h.allowed(workspace,action)
 }
 if !permit(){return CommentReceipt{},errPermission}
 r,e:=h.lookup(ctx,workspace);if e!=nil{return CommentReceipt{},e}
 s,e:=h.store(r);if e!=nil{return CommentReceipt{},e}
 if _,e=boundHead(ctx,s,r);e!=nil{return CommentReceipt{},e}
 return s.actOnChange(ctx,q,permit)
}
