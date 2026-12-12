//go:build linux

package opentdfbridge

import (
 "bytes"
 "context"
 "crypto/aes"
 "crypto/cipher"
 "errors"
 "os"
 "path/filepath"
 "strings"
 "testing"
)
func createFixture(t *testing.T)creationService{t.Helper();root:=t.TempDir();registry:=t.TempDir();for _,p:=range []string{root,registry}{if e:=os.Chmod(p,0700);e!=nil{t.Fatal(e)}};block,e:=aes.NewCipher(make([]byte,32));if e!=nil{t.Fatal(e)};a,e:=cipher.NewGCM(block);if e!=nil{t.Fatal(e)};return creationService{root,registry,"alice",nativeFixtureCipher{a},func()bool{return true}}}
const importFixture=`{"format":"bento/slides","version":1,"docId":"original-document","title":"SYNTHETIC SECRET 9253","size":{"width":1280,"height":720},"slides":[{"id":"slide1","elements":[{"id":"text1","type":"text","html":"literal data"}]}]}`
func TestCreateBlank(t *testing.T){ctx:=context.Background();s:=createFixture(t);op,e:=s.reserve(ctx,"blank");if e!=nil{t.Fatal(e)};rows,e:=s.published(ctx);if e!=nil||len(rows)!=0{t.Fatal(rows,e)};r,e:=s.complete(ctx,op,nil);if e!=nil||!revisionID(r.Workspace)||!revisionID(r.Revision)||r.DocumentID!=r.Workspace{t.Fatal(r,e)};r2,e:=s.complete(ctx,op,nil);if e!=nil||r2!=r{t.Fatal(r2,e)};rows,e=s.published(ctx);if e!=nil||len(rows)!=1||rows[0]!=r{t.Fatal(rows,e)};store,e:=openRevisionPersistence(s.root,r.Workspace,s.subject,s.cipher,func(bool)bool{return true});if e!=nil{t.Fatal(e)};data,e:=store.read(ctx,r.Revision);if e!=nil{t.Fatal(e)};id,e:=importIdentity(data);if e!=nil||id!=r.DocumentID{t.Fatal(id,e)}}
func TestImportExactBytesAndOwnership(t *testing.T){ctx:=context.Background();s:=createFixture(t);op,e:=s.reserve(ctx,"import");if e!=nil{t.Fatal(e)};other:=s;other.subject="bob";if _,e=other.complete(ctx,op,[]byte(importFixture));!errors.Is(e,errPermission){t.Fatal(e)};r,e:=s.complete(ctx,op,[]byte(importFixture));if e!=nil||r.DocumentID!="original-document"{t.Fatal(r,e)};rows,e:=other.published(ctx);if e!=nil||len(rows)!=0{t.Fatal(rows,e)};store,e:=openRevisionPersistence(s.root,r.Workspace,s.subject,s.cipher,func(bool)bool{return true});if e!=nil{t.Fatal(e)};b,e:=store.read(ctx,r.Revision);if e!=nil||!bytes.Equal(b,[]byte(importFixture)){t.Fatal(e)};if _,e=s.complete(ctx,op,[]byte(strings.Replace(importFixture,"SECRET","CHANGED",1)));!errors.Is(e,errConflict){t.Fatal(e)};for _,root:=range []string{s.root,s.registry}{if e=filepath.Walk(root,func(p string,i os.FileInfo,e error)error{if e!=nil{return e};if !i.IsDir(){b,e:=os.ReadFile(p);if e!=nil{return e};if bytes.Contains(b,[]byte("SYNTHETIC SECRET 9253")){t.Fatal("plaintext document in registry/store")}};return nil});e!=nil{t.Fatal(e)}}}
func TestImportInvalid(t *testing.T){ctx:=context.Background();s:=createFixture(t);op,e:=s.reserve(ctx,"import");if e!=nil{t.Fatal(e)};for _,data:=range []string{"<html><script>not data</script></html>","{}",strings.Replace(importFixture,`"version":1`,`"version":2`,1),strings.Replace(importFixture,`"docId":`,`"collab":{},"docId":`,1),strings.Replace(importFixture,`"docId":`,`"readonly":true,"docId":`,1),strings.Replace(importFixture,`"docId":`,`"docId":"duplicate","docId":`,1),strings.Replace(importFixture,`"elements":[`, `"elements":[{"id":"text1","type":"text"},`,1)}{if _,e=s.complete(ctx,op,[]byte(data));e==nil{t.Fatal("accepted invalid import")}};rows,e:=s.published(ctx);if e!=nil||len(rows)!=0{t.Fatal(rows,e)}}
type revokeCipher struct{revisionCipher;revoke func()}
func(c revokeCipher)Seal(ctx context.Context,b []byte)([]byte,error){out,e:=c.revisionCipher.Seal(ctx,b);c.revoke();return out,e}
func TestCreationRevocationAndRecovery(t *testing.T){ctx:=context.Background();s:=createFixture(t);active:=true;s.active=func()bool{return active};op,e:=s.reserve(ctx,"import");if e!=nil{t.Fatal(e)};base:=s.cipher;s.cipher=revokeCipher{base,func(){active=false}};if _,e=s.complete(ctx,op,[]byte(importFixture));!errors.Is(e,errPermission){t.Fatal(e)};if _,e=s.published(ctx);!errors.Is(e,errPermission){t.Fatal(e)};active=true;s.cipher=base;rows,e:=s.published(ctx);if e!=nil||len(rows)!=0{t.Fatal(rows,e)};r,e:=s.complete(ctx,op,[]byte(importFixture));if e!=nil||r.Revision==""{t.Fatal(r,e)}}
func TestCreationRecoverUnpublishedCommit(t *testing.T){ctx:=context.Background();s:=createFixture(t);op,e:=s.reserve(ctx,"import");if e!=nil{t.Fatal(e)};rec,e:=s.record(op);if e!=nil{t.Fatal(e)};store,e:=openRevisionPersistence(s.root,rec.Workspace,s.subject,s.cipher,func(bool)bool{return true});if e!=nil{t.Fatal(e)};rev,e:=store.commit(ctx,"",op,[]byte(importFixture));if e!=nil{t.Fatal(e)};rows,e:=s.published(ctx);if e!=nil||len(rows)!=0{t.Fatal(rows,e)};r,e:=s.complete(ctx,op,[]byte(importFixture));if e!=nil||r.Revision!=rev{t.Fatal(r,e)};rows,e=s.published(ctx);if e!=nil||len(rows)!=1{t.Fatal(rows,e)}}
