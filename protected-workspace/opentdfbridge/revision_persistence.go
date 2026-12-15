//go:build linux

package opentdfbridge

import (
 "bytes"
 "context"
 "crypto/rand"
 "encoding/hex"
 "encoding/json"
 "errors"
 "io"
 "os"
 "path/filepath"
 "syscall"
 "time"
)

// Internal host-only persistence contract. The real adapter implements both
// methods; test substitutes are never part of the production constructor.
type revisionCipher interface {
 Seal(context.Context, []byte) ([]byte, error)
 Open(context.Context, []byte) ([]byte, error)
}

const revisionLimit = 256*1024*1024 - 65536
const ciphertextLimit = 272*1024*1024
const indexLimit = 4*1024*1024
const maxRevisions = 4096

var errRevision = errors.New("revision unavailable or invalid")
var errConflict = errors.New("revision conflict")
var errPermission = errors.New("workspace operation denied")

// Trusted host must supply a private, persistent, broker-owned directory,
// stable authenticated subject, and live operation authorization. The root
// is not a renderer path. No claim against a privileged filesystem attacker,
// whole-store rollback or power loss on a filesystem without fsync semantics.
type revisionStore struct {
 dir, workspace, subject string
 cipher revisionCipher
 allow func(write bool) bool
}
type revisionMeta struct { ID, Parent, Operation string }
type revisionIndex struct { Version int; Head string; Revisions []revisionMeta }
type revisionEnvelope struct {
 Version int
 Workspace, ID, Parent, Operation, Subject string
 Data []byte
 Review *reviewEvent `json:"Review,omitempty"`
}

func revisionID(s string) bool {
 if len(s)!=32 { return false }; for _,c:=range s { if !(c>='0'&&c<='9'||c>='a'&&c<='f') {return false} }; return true
}
func newRevisionID() (string,error) { var b [16]byte; _,e:=rand.Read(b[:]);return hex.EncodeToString(b[:]),e }
func openRevisionPersistence(root, workspace, subject string, c revisionCipher, allow func(bool)bool) (*revisionStore,error) {
 if !filepath.IsAbs(root)||!revisionID(workspace)||subject==""||len(subject)>512||c==nil||allow==nil {return nil,errRevision}
 check:=func(p string)bool{ i,e:=os.Lstat(p);return e==nil&&i.IsDir()&&i.Mode().Perm()==0700 }
 if !check(root){return nil,errRevision}; dir:=filepath.Join(root,workspace)
 if e:=os.Mkdir(dir,0700);e!=nil&&!errors.Is(e,os.ErrExist){return nil,e};if !check(dir){return nil,errRevision}
 if e:=syncDirectory(root);e!=nil{return nil,e}
 return &revisionStore{dir,workspace,subject,c,allow},nil
}
func syncDirectory(p string) error { d,e:=os.Open(p);if e!=nil{return e};defer d.Close();return d.Sync() }
func (s *revisionStore) authorized(ctx context.Context,write bool) error {if e:=ctx.Err();e!=nil{return e};if !s.allow(write){return errPermission};return nil}
func (s *revisionStore) lock(ctx context.Context)(func(),error){
 f,e:=os.OpenFile(filepath.Join(s.dir,"lock"),os.O_CREATE|os.O_RDWR|syscall.O_NOFOLLOW,0600);if e!=nil{return nil,e}
 for {e=syscall.Flock(int(f.Fd()),syscall.LOCK_EX|syscall.LOCK_NB);if e==nil{return func(){_ = f.Close()},nil};if e!=syscall.EWOULDBLOCK&&e!=syscall.EAGAIN{f.Close();return nil,e};select{case <-ctx.Done():f.Close();return nil,ctx.Err();case <-time.After(10*time.Millisecond):}}
}
func readBounded(path string,limit int)([]byte,error){f,e:=os.OpenFile(path,os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK,0);if e!=nil{return nil,e};defer f.Close();st,e:=f.Stat();if e!=nil||!st.Mode().IsRegular()||st.Mode().Perm()!=0600||st.Size()>int64(limit){return nil,errRevision};b,e:=io.ReadAll(io.LimitReader(f,int64(limit)+1));if e!=nil||len(b)>limit{return nil,errRevision};return b,nil}
func (s *revisionStore) index()(revisionIndex,error){
 b,e:=readBounded(filepath.Join(s.dir,"index.json"),indexLimit);if errors.Is(e,os.ErrNotExist){return revisionIndex{Version:1},nil};if e!=nil{return revisionIndex{},e}
 var x revisionIndex;if json.Unmarshal(b,&x)!=nil||x.Version!=1||len(x.Revisions)>maxRevisions{return revisionIndex{},errRevision};last:="";ids:=map[string]bool{};ops:=map[string]bool{}
 for _,r:=range x.Revisions{if !revisionID(r.ID)||!revisionID(r.Operation)||r.Parent!=last||ids[r.ID]||ops[r.Operation]{return revisionIndex{},errRevision};ids[r.ID]=true;ops[r.Operation]=true;last=r.ID};if x.Head!=last{return revisionIndex{},errRevision};return x,nil
}
// Writes a complete durable file before publishing its name. The trusted
// directory and flock serialize writers; no plaintext is passed here.
func publish(dir,name string,b []byte)error{
 f,e:=os.CreateTemp(dir,".pending-");if e!=nil{return e};tmp:=f.Name();defer os.Remove(tmp);defer f.Close()
 if _,e=f.Write(b);e!=nil{return e};if e=f.Sync();e!=nil{return e};if e=f.Close();e!=nil{return e};if e=os.Rename(tmp,filepath.Join(dir,name));e!=nil{return e};return syncDirectory(dir)
}
// Binary framing avoids base64 inflation of the deck inside the TDF.
func encodeRevision(r revisionEnvelope)([]byte,error){data:=r.Data;r.Data=nil;header,e:=json.Marshal(r);if e!=nil||len(header)>16384{return nil,errRevision};b:=make([]byte,0,len(header)+1+len(data));b=append(b,header...);b=append(b,'\n');return append(b,data...),nil}
func decodeRevision(b []byte)(revisionEnvelope,error){var r revisionEnvelope;i:=bytes.IndexByte(b,'\n');if i<0||i>16384||json.Unmarshal(b[:i],&r)!=nil||r.Data!=nil||len(b)-i-1>revisionLimit||len(b)==i+1{return r,errRevision};r.Data=b[i+1:];return r,nil}
func (s *revisionStore) load(ctx context.Context,m revisionMeta)(revisionEnvelope,error){
 b,e:=readBounded(filepath.Join(s.dir,m.ID+".tdf"),ciphertextLimit);if e!=nil{return revisionEnvelope{},errRevision};return s.openSealedRevision(ctx,m,b)
}
// Verify the exact ciphertext supplied by a host-owned reader, not a second
// filesystem read. This binds export verification to the bytes collected.
func (s *revisionStore) openSealedRevision(ctx context.Context,m revisionMeta,b []byte)(revisionEnvelope,error){
 if len(b)==0||len(b)>ciphertextLimit{return revisionEnvelope{},errRevision};plain,e:=s.cipher.Open(ctx,b);if e!=nil{return revisionEnvelope{},errRevision};defer clear(plain)
 r,e:=decodeRevision(plain);if e!=nil||r.Version!=1||r.Workspace!=s.workspace||r.ID!=m.ID||r.Parent!=m.Parent||r.Operation!=m.Operation||r.Subject==""||!validReviewEvent(r.Review)||(r.Review!=nil&&r.Parent==""){return revisionEnvelope{},errRevision};r.Data=bytes.Clone(r.Data);return r,nil
}
func (s *revisionStore) read(ctx context.Context,id string)([]byte,error){
 if e:=s.authorized(ctx,false);e!=nil{return nil,e};if !revisionID(id){return nil,errRevision};unlock,e:=s.lock(ctx);if e!=nil{return nil,e};defer unlock();x,e:=s.index();if e!=nil{return nil,e}
 for _,m:=range x.Revisions{if m.ID==id{r,e:=s.load(ctx,m);if e!=nil{return nil,e};if e=s.authorized(ctx,false);e!=nil{clear(r.Data);return nil,e};return r.Data,nil}};return nil,errRevision
}
func (s *revisionStore) head(ctx context.Context)(string,error){if e:=s.authorized(ctx,false);e!=nil{return "",e};unlock,e:=s.lock(ctx);if e!=nil{return "",e};defer unlock();x,e:=s.index();if e!=nil{return "",e};if e=s.authorized(ctx,false);e!=nil{return "",e};return x.Head,nil}
// Commit accepts an opaque operation ID generated by the client. Retry compares
// authenticated plaintext in memory, not a stored plaintext digest. A different
// actor cannot claim another actor's operation. The index is the commit point;
// files left before that point are unreachable orphans (GC is future work).
func (s *revisionStore) commit(ctx context.Context,base,op string,data []byte)(string,error){
 if e:=s.authorized(ctx,true);e!=nil{return "",e};if (base!=""&&!revisionID(base))||!revisionID(op)||len(data)==0||len(data)>revisionLimit{return "",errRevision};data=bytes.Clone(data);defer clear(data)
 unlock,e:=s.lock(ctx);if e!=nil{return "",e};defer unlock();x,e:=s.index();if e!=nil{return "",e}
 for _,m:=range x.Revisions{if m.Operation==op{r,e:=s.load(ctx,m);if e!=nil{return "",e};defer clear(r.Data);if r.Review!=nil||r.Subject!=s.subject||m.Parent!=base||!bytes.Equal(r.Data,data){return "",errConflict};if e=s.authorized(ctx,true);e!=nil{return "",e};if e=syncDirectory(s.dir);e!=nil{return "",e};return m.ID,nil}}
 return s.publishRevisionLocked(ctx,x,base,op,data,nil,func()bool{return true})
}
// Shared publication under the already-held revision lock. The additional
// policy is checked before sealing and at the publication boundaries.
func(s *revisionStore) publishRevisionLocked(ctx context.Context,x revisionIndex,base,op string,data []byte,review *reviewEvent,permit func()bool)(string,error){
 if !permit(){return "",errPermission};if e:=s.authorized(ctx,true);e!=nil{return "",e}
 if x.Head!=base||len(x.Revisions)>=maxRevisions{return "",errConflict};id,e:=newRevisionID();if e!=nil{return "",e};m:=revisionMeta{id,base,op};raw,e:=encodeRevision(revisionEnvelope{Version:1,Workspace:s.workspace,ID:id,Parent:base,Operation:op,Subject:s.subject,Data:data,Review:review});if e!=nil{return "",e};defer clear(raw)
 sealed,e:=s.cipher.Seal(ctx,raw);if e!=nil||len(sealed)==0||len(sealed)>ciphertextLimit{return "",errRevision}
 check,e:=s.cipher.Open(ctx,sealed);if e!=nil{return "",errRevision};equal:=bytes.Equal(check,raw);clear(check);if !equal{return "",errRevision};if e=s.authorized(ctx,true);e!=nil{return "",e};if !permit(){return "",errPermission}
 if e=publish(s.dir,id+".tdf",sealed);e!=nil{return "",e};x.Head=id;x.Revisions=append(x.Revisions,m);index,e:=json.Marshal(x);if e!=nil||len(index)>indexLimit{return "",errRevision};if e=s.authorized(ctx,true);e!=nil{return "",e};if !permit(){return "",errPermission};if e=publish(s.dir,"index.json",index);e!=nil{return "",e};if !permit(){return "",errPermission};return id,nil
}
