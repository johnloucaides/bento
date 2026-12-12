//go:build linux

package opentdfbridge

import (
 "bytes"
 "context"
 "errors"
 "os"
 "path/filepath"
 "testing"
)
func TestSelectedImport(t *testing.T){ctx:=context.Background();s:=publishedFixture(t);op,e:=s.reserve(ctx,"import");if e!=nil{t.Fatal(e)};p:=filepath.Join(t.TempDir(),"document.json");if e=os.WriteFile(p,[]byte(publishedDoc),0600);e!=nil{t.Fatal(e)};f,e:=os.Open(p);if e!=nil{t.Fatal(e)};defer f.Close();if _,e=f.Seek(5,0);e!=nil{t.Fatal(e)};r,e:=s.completeSelected(ctx,op,f);if e!=nil{t.Fatal(e)};if n,e:=f.Seek(0,1);e!=nil||n!=5{t.Fatal(n,e)};h:=publishedHost{s,allowPublished,nil};store,_,e:=h.selectWorkspace(ctx,r.Workspace,r.Revision,"view");if e!=nil{t.Fatal(e)};b,e:=store.read(ctx,r.Revision);if e!=nil||!bytes.Equal(b,[]byte(publishedDoc)){t.Fatal(e)};again,e:=s.completeSelected(ctx,op,f);if e!=nil||again!=r{t.Fatal(again,e)}}
func TestSelectedImportDenials(t *testing.T){ctx:=context.Background();s:=publishedFixture(t);op,e:=s.reserve(ctx,"import");if e!=nil{t.Fatal(e)};r,w,e:=os.Pipe();if e!=nil{t.Fatal(e)};defer r.Close();defer w.Close();if _,e=s.completeSelected(ctx,op,r);!errors.Is(e,errCreation){t.Fatal(e)};dir,e:=os.Open(t.TempDir());if e!=nil{t.Fatal(e)};defer dir.Close();if _,e=s.completeSelected(ctx,op,dir);!errors.Is(e,errCreation){t.Fatal(e)};f,e:=os.CreateTemp(t.TempDir(),"oversize");if e!=nil{t.Fatal(e)};defer f.Close();if e=f.Truncate(revisionLimit+1);e!=nil{t.Fatal(e)};if _,e=s.completeSelected(ctx,op,f);!errors.Is(e,errCreation){t.Fatal(e)};other:=s;other.subject="bob";if _,e=other.completeSelected(ctx,op,f);!errors.Is(e,errPermission){t.Fatal(e)};cancelled,cancel:=context.WithCancel(ctx);cancel();if _,e=s.completeSelected(cancelled,op,f);!errors.Is(e,context.Canceled){t.Fatal(e)};rows,e:=s.published(ctx);if e!=nil||len(rows)!=0{t.Fatal(rows,e)}}
