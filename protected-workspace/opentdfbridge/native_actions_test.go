//go:build linux

package opentdfbridge

import (
 "context"
 "errors"
 "os"
 "path/filepath"
 "strings"
 "testing"
)
func TestNativeActionConsent(t *testing.T){ctx:=context.Background();s:=publishedFixture(t);a:=nativeActions{service:s,consent:func(context.Context)(bool,error){return false,nil},picker:func(context.Context)(*os.File,error){return nil,nil}};for _,kind:=range []string{"blank","import"}{if _,e:=a.start(ctx,kind);!errors.Is(e,errActionCancelled){t.Fatal(e)}};rows,e:=s.published(ctx);if e!=nil||len(rows)!=0||a.pending!=""{t.Fatal(rows,e)};a.consent=func(context.Context)(bool,error){return true,nil};if r,e:=a.start(ctx,"blank");e!=nil||r.Revision==""{t.Fatal(r,e)};if a.close()!=""{t.Fatal("pending")};if _,e=a.start(ctx,"blank");!errors.Is(e,errPermission){t.Fatal(e)}}
func TestNativeActionReconcile(t *testing.T){ctx:=context.Background();s:=publishedFixture(t);p:=filepath.Join(t.TempDir(),"doc.json");if e:=os.WriteFile(p,[]byte(publishedDoc),0600);e!=nil{t.Fatal(e)};active:=true;s.active=func()bool{return active};calls:=0;var selected *os.File;original:=s.cipher;s.cipher=actionRevokeCipher{original,func(){active=false}};a:=nativeActions{service:s,picker:func(context.Context)(*os.File,error){calls++;var e error;selected,e=os.Open(p);return selected,e}};if _,e:=a.start(ctx,"import");!errors.Is(e,errPermission){t.Fatal(e)};op:=a.pending;if !revisionID(op){t.Fatal("lost reservation")};active=true;a.service.cipher=original;if _,e:=a.start(ctx,"import");!errors.Is(e,errActionPending)||calls!=1{t.Fatal(e,calls)};r,e:=a.retry(ctx);if e!=nil||r.Operation!=op||calls!=1{t.Fatal(r,e)};if _,e=selected.Stat();e==nil{t.Fatal("descriptor left open")};rows,e:=s.published(ctx);if e!=nil||len(rows)!=1{t.Fatal(rows,e)}}
type actionRevokeCipher struct{revisionCipher;revoke func()}
func(c actionRevokeCipher)Seal(ctx context.Context,b []byte)([]byte,error){out,e:=c.revisionCipher.Seal(ctx,b);c.revoke();return out,e}
func TestNativePickerSelection(t *testing.T){dir:=t.TempDir();p:=filepath.Join(dir,"doc.json");if e:=os.WriteFile(p,[]byte(publishedDoc),0600);e!=nil{t.Fatal(e)};f,e:=openSelection([]byte(p+"\n"));if e!=nil{t.Fatal(e)};f.Close();link:=filepath.Join(dir,"link");if e=os.Symlink(p,link);e!=nil{t.Fatal(e)};for _,raw:=range []string{"relative\n",p,p+"\nother\n",p+"\x00\n",link+"\n",dir+"\n",strings.Repeat("x",4097)}{if f,e:=openSelection([]byte(raw));e==nil{f.Close();t.Fatal("accepted unsafe selection")}};var out pickerOutput;if _,e=out.Write([]byte(strings.Repeat("x",4097)));e==nil{t.Fatal("accepted oversized output")}}
func TestNativePickerDeniesUnadmitted(t *testing.T){if f,e:=runNativePicker(context.Background(),"/bin/false",nil,func()bool{return false});f!=nil||!errors.Is(e,errPermission){t.Fatal(e)}}
func TestNativePickerEnvironment(t *testing.T){if _,e:=pickerEnvironment([]string{"DISPLAY=:1","HOME=/home/test"});e!=nil{t.Fatal(e)};for _,env:=range [][]string{{"LD_PRELOAD=evil"},{"DISPLAY=:1","DISPLAY=:2"},{"DISPLAY=bad\nvalue"},{"TOKEN=secret"}}{if _,e:=pickerEnvironment(env);e==nil{t.Fatal("accepted unsafe environment")}}}

func TestNativeDocumentConsent(t *testing.T){
 ctx:=context.Background();s:=publishedFixture(t);presentationCalls,documentCalls:=0,0
 a:=nativeActions{service:s,consent:func(context.Context)(bool,error){presentationCalls++;return true,nil}}
 if _,e:=a.start(ctx,"blank-type");!errors.Is(e,errPermission){t.Fatal(e)}
 a.consentDocument=func(context.Context)(bool,error){documentCalls++;return false,nil}
 if _,e:=a.start(ctx,"blank-type");!errors.Is(e,errActionCancelled){t.Fatal(e)}
 if rows,e:=s.published(ctx);e!=nil||len(rows)!=0||presentationCalls!=0||documentCalls!=1{t.Fatal(rows,e,presentationCalls,documentCalls)}
 a.consentDocument=func(context.Context)(bool,error){documentCalls++;return true,nil}
 r,e:=a.start(ctx,"blank-type");if e!=nil{t.Fatal(e)}
 record,e:=s.record(r.Operation);if e!=nil||record.Format!="bento/type"||presentationCalls!=0||documentCalls!=2{t.Fatal(record,e)}
}
