//go:build linux

package opentdfbridge

import (
 "bytes"
 "context"
 "encoding/json"
 "errors"
 "io"
 "math"
 "os"
 "path/filepath"
 "time"
 "unicode/utf8"
)

// Separate broker-owned registry. Only administrative metadata is stored
// here in cleartext (owner, IDs, kind, time and publication state). No title,
// document bytes, keys or source filenames. Neither root is renderer-chosen.
type CreationReceipt struct {
 Workspace string `json:"workspace"`
 Operation string `json:"operation"`
 Revision string `json:"revision"`
 DocumentID string `json:"documentId"`
}
type creationRecord struct {
 Version int
 Subject, Workspace, Operation, Kind, Created, Revision, DocumentID, Format string
}
type creationService struct {
 root, registry, subject string
 cipher revisionCipher
 active func()bool
}
var errCreation=errors.New("workspace creation unavailable or invalid")
func privateDirectory(path string)bool{ i,e:=os.Lstat(path);return e==nil&&i.IsDir()&&i.Mode().Perm()==0700 }
func (s creationService) valid()bool{return s.active!=nil&&s.active()&&s.cipher!=nil&&s.subject!=""&&len(s.subject)<=512&&filepath.IsAbs(s.root)&&filepath.IsAbs(s.registry)&&filepath.Clean(s.root)!=filepath.Clean(s.registry)&&privateDirectory(s.root)&&privateDirectory(s.registry)}
// Trusted host reserves an opaque operation, not a caller-selected path. A
// crash may leave an unpublished orphan. Never reuse a preexisting directory.
func (s creationService) reserve(ctx context.Context,kind string)(string,error){
 if !s.valid(){return "",errPermission};if kind!="blank"&&kind!="blank-type"&&kind!="import"{return "",errCreation};if e:=ctx.Err();e!=nil{return "",e}
 op,e:=newRevisionID();if e!=nil{return "",e};id,e:=newRevisionID();if e!=nil{return "",e}
 dir:=filepath.Join(s.registry,op);if e=os.Mkdir(dir,0700);e!=nil{return "",errCreation}
 if e=os.Mkdir(filepath.Join(s.root,id),0700);e!=nil{return "",errCreation};if e=syncDirectory(s.root);e!=nil{return "",e}
 if !s.valid(){return "",errPermission};if e=ctx.Err();e!=nil{return "",e}
 r:=creationRecord{Version:1,Subject:s.subject,Workspace:id,Operation:op,Kind:kind,Created:time.Now().UTC().Format(time.RFC3339Nano)}
 b,e:=json.Marshal(r);if e!=nil{return "",errCreation};if e=publish(dir,"creation.json",b);e!=nil{return "",e};if e=syncDirectory(s.registry);e!=nil{return "",e}
 return op,nil
}
func (s creationService) record(op string)(creationRecord,error){
 var r creationRecord;if !revisionID(op){return r,errCreation};dir:=filepath.Join(s.registry,op);if !privateDirectory(dir){return r,errCreation}
 b,e:=readBounded(filepath.Join(dir,"creation.json"),8192);if e!=nil||json.Unmarshal(b,&r)!=nil||r.Version!=1||r.Operation!=op||!revisionID(r.Workspace)||r.Subject==""||len(r.Subject)>512||(r.Kind!="blank"&&r.Kind!="blank-type"&&r.Kind!="import")||(r.Revision!=""&&(!revisionID(r.Revision)||r.DocumentID==""))||(r.Revision==""&&r.DocumentID!=""){return creationRecord{},errCreation}
 if r.Format!=""&&(r.Revision==""||(r.Format!="bento/type"&&r.Format!="bento/slides")||(r.Kind=="blank"&&r.Format!="bento/slides")||(r.Kind=="blank-type"&&r.Format!="bento/type")){return creationRecord{},errCreation}
 if _,e=time.Parse(time.RFC3339Nano,r.Created);e!=nil{return creationRecord{},errCreation};return r,nil
}
func blankCreation(r creationRecord)[]byte{
 if r.Kind=="blank-type"{ b,_:=json.Marshal(map[string]any{"format":"bento/type","version":1,"docId":r.Workspace,"title":"Untitled","page":map[string]int{"width":816,"height":1056,"marginX":104,"marginTop":104,"marginBottom":104},"body":[]any{map[string]string{"id":r.Workspace+"-paragraph","kind":"para","text":""}},"footnotes":map[string]any{},"revisions":[]any{},"signatures":map[string]any{}});return b }
 b,_:=json.Marshal(map[string]any{"format":"bento/slides","version":1,"docId":r.Workspace,"title":"Untitled","size":map[string]int{"width":1280,"height":720},"theme":map[string]string{"background":"#FFFFFF","color":"#1E2A3A","accent":"#F7A600","fontFamily":"sans-serif"},"modified":r.Created,"slides":[]any{map[string]any{"id":r.Workspace+"-slide","background":"#FFFFFF","transition":"fade","elements":[]any{},"notes":""}}});return b
}
// Bounded structural admission, not full semantic/model validation. Imported
// JSON is data only; no HTML shell parsing/execution or normalization here.
func importIdentity(data []byte)(string,error){
 if len(data)==0||len(data)>revisionLimit||!utf8.Valid(data){return "",errCreation}
 id,ro,e:=documentIdentity(data);if e!=nil||ro{return "",errCreation}
 if documentFormat(data)=="bento/type"{return id,nil}
 var doc,size map[string]json.RawMessage;var version int;var width,height float64;var slides []json.RawMessage
 if json.Unmarshal(data,&doc)!=nil||json.Unmarshal(doc["version"],&version)!=nil||version!=1||json.Unmarshal(doc["size"],&size)!=nil||json.Unmarshal(size["width"],&width)!=nil||json.Unmarshal(size["height"],&height)!=nil||math.IsNaN(width)||math.IsNaN(height)||width<1||width>100000||height<1||height>100000||json.Unmarshal(doc["slides"],&slides)!=nil||len(slides)==0||len(slides)>10000{return "",errCreation}
 seen:=map[string]bool{};count:=0
 for _,raw:=range slides{var slide map[string]json.RawMessage;var slideID string;var elements []json.RawMessage;if json.Unmarshal(raw,&slide)!=nil||json.Unmarshal(slide["id"],&slideID)!=nil||slideID==""||len(slideID)>512||seen[slideID]||json.Unmarshal(slide["elements"],&elements)!=nil||elements==nil||len(elements)>10000{return "",errCreation};seen[slideID]=true;ids:=map[string]bool{}
  for _,raw:=range elements{var el map[string]json.RawMessage;var elID,kind string;count++;if count>100000||json.Unmarshal(raw,&el)!=nil||json.Unmarshal(el["id"],&elID)!=nil||json.Unmarshal(el["type"],&kind)!=nil||elID==""||len(elID)>512||kind==""||len(kind)>128||ids[elID]{return "",errCreation};ids[elID]=true}
 }
 return id,nil
}
// Complete is idempotent for the same reservation, actor and exact bytes.
// The revision index is committed first, then the separate registry record.
// If publication fails, retry the same reservation, not a new one. Never
// delete a possibly committed revision on an uncertain error.
func (s creationService) complete(ctx context.Context,op string,input []byte)(CreationReceipt,error){
 var empty CreationReceipt;if !s.valid(){return empty,errPermission};if !revisionID(op){return empty,errCreation};dir:=filepath.Join(s.registry,op);if !privateDirectory(dir){return empty,errCreation}
 lock:=revisionStore{dir:dir};unlock,e:=lock.lock(ctx);if e!=nil{return empty,e};defer unlock()
 r,e:=s.record(op);if e!=nil||r.Subject!=s.subject{return empty,errPermission};if !s.valid(){return empty,errPermission}
 var data []byte
 if r.Kind=="blank"||r.Kind=="blank-type"{if len(input)!=0{return empty,errCreation};data=blankCreation(r)}else{if len(input)==0||len(input)>revisionLimit{return empty,errCreation};data=bytes.Clone(input)};defer clear(data)
 id,e:=importIdentity(data);if e!=nil{return empty,e};if r.Revision!=""&&(r.DocumentID!=id||(r.Format!=""&&r.Format!=documentFormat(data))){return empty,errConflict}
 if !privateDirectory(filepath.Join(s.root,r.Workspace)){return empty,errCreation}
 allow:=func(bool)bool{return s.valid()}
 store,e:=openRevisionPersistence(s.root,r.Workspace,s.subject,s.cipher,allow);if e!=nil{return empty,e}
 rev,e:=store.commit(ctx,"",op,data);if e!=nil{return empty,e}
 if !s.valid(){return empty,errPermission};if e=ctx.Err();e!=nil{return empty,e}
 if r.Revision!=""&&r.Revision!=rev{return empty,errConflict}
 if r.Revision==""{r.Revision=rev;r.DocumentID=id;r.Format=documentFormat(data);b,e:=json.Marshal(r);if e!=nil{return empty,errCreation};if e=publish(dir,"creation.json",b);e!=nil{return empty,e}}
 if e=syncDirectory(dir);e!=nil{return empty,e};if !s.valid(){return empty,errPermission}
 return CreationReceipt{r.Workspace,op,rev,id},nil
}
// Published records for the owning actor only. Registry metadata is not a
// general ACL provider and is not proof of successful present-day decryption.
func(s creationService) published(ctx context.Context)([]CreationReceipt,error){
 if !s.valid(){return nil,errPermission};d,e:=os.Open(s.registry);if e!=nil{return nil,e};defer d.Close();entries,e:=d.ReadDir(10001);if e!=nil&&!errors.Is(e,io.EOF){return nil,e};if len(entries)>10000{return nil,errCreation}
 rows:=[]CreationReceipt{};for _,entry:=range entries{if e=ctx.Err();e!=nil{return nil,e};if !entry.IsDir()||!revisionID(entry.Name()){continue};r,e:=s.record(entry.Name());if e!=nil||r.Subject!=s.subject||r.Revision==""{continue};rows=append(rows,CreationReceipt{r.Workspace,r.Operation,r.Revision,r.DocumentID})};if !s.valid(){return nil,errPermission};return rows,nil
}
