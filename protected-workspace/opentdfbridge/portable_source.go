//go:build linux

package opentdfbridge

import (
 "context"
 "crypto/sha512"
 "path/filepath"
)

// Internal candidate input to the Forge packager, NOT a portable wire format,
// signed manifest, or evidence of individual object encryption. The current
// Bento provider protects whole document revisions. Keep all metadata inside
// the trusted host until an authorized, qualified packager seals it.
const portableSourceLimit = 64 * 1024 * 1024
const portableSourceRevisions = 128

type portableRevisionSource struct {
 ID, Parent, Operation string
 Digest [48]byte
 Ciphertext []byte
}
type portableSource struct {
 Workspace, Head, Genesis, GenesisOperation, DocumentID, Format string
 Revisions []portableRevisionSource
}

// Explicit host-owned selection of a published current head. No renderer RPC,
// destination, signing, decryption key, or import path. Require distinct
// export/history/review permissions even if a caller can read current content.
// Existing scope-wide policy cannot express per-revision entitlements; this
// collector is limited to the synthetic owner-only registry and must not be
// wired to production until qualified historical authority is available.
func (h publishedHost) collectPortableSource(ctx context.Context, id, head string) (portableSource,error) {
 var empty portableSource
 permit:=func()bool{return h.allowed(id,"export")&&h.allowed(id,"history.read")&&h.allowed(id,"review.read")}
 check:=func()error{if e:=ctx.Err();e!=nil{return e};if !permit(){return errPermission};return nil}
 if e:=check();e!=nil{return empty,e};if !revisionID(head){return empty,errRevision}
 r,e:=h.lookup(ctx,id);if e!=nil{return empty,e}
 s,e:=h.store(r);if e!=nil{return empty,e}
 record,e:=h.registry.record(r.Operation);if e!=nil{return empty,e}
 unlock,e:=s.lock(ctx);if e!=nil{return empty,e};defer unlock()
 if e=check();e!=nil{return empty,e}
 x,e:=s.index();if e!=nil{return empty,e}
 if len(x.Revisions)==0||len(x.Revisions)>portableSourceRevisions||x.Revisions[0].ID!=r.Revision||x.Revisions[0].Operation!=r.Operation{return empty,errRevision}
 if x.Head!=head{return empty,errConflict}
 out:=portableSource{Workspace:id,Head:head,Genesis:r.Revision,GenesisOperation:r.Operation,DocumentID:r.DocumentID,Revisions:make([]portableRevisionSource,0,len(x.Revisions))}
 remaining:=portableSourceLimit;format:=record.Format
 for _,m:=range x.Revisions{
  if e=check();e!=nil{return empty,e}
  if remaining<=0{return empty,errRevision}
  sealed,e:=readBounded(filepath.Join(s.dir,m.ID+".tdf"),remaining);if e!=nil{return empty,errRevision}
  // Authenticate exactly the bytes we will supply, then discard plaintext.
  if e=check();e!=nil{return empty,e}
  envelope,e:=s.openSealedRevision(ctx,m,sealed);if e!=nil{return empty,e}
  doc,ro,identityErr:=documentIdentity(envelope.Data);kind:=documentFormat(envelope.Data);clear(envelope.Data)
  if identityErr!=nil||ro||doc!=r.DocumentID||(kind!="bento/type"&&kind!="bento/slides"){return empty,errRevision}
  if format==""{format=kind};if format!=kind{return empty,errRevision}
  if e=check();e!=nil{return empty,e}
  out.Revisions=append(out.Revisions,portableRevisionSource{ID:m.ID,Parent:m.Parent,Operation:m.Operation,Digest:sha512.Sum384(sealed),Ciphertext:sealed})
  remaining-=len(sealed)
 }
 if e=check();e!=nil{return empty,e}
 out.Format=format
 return out,nil
}
