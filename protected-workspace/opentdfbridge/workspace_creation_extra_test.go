//go:build linux

package opentdfbridge

import (
 "context"
 "errors"
 "strings"
 "sync"
 "testing"
)
func TestImportExactFieldNames(t *testing.T){for _,key:=range []string{"version","size","width","height","slides","id","elements","type"}{data:=strings.Replace(importFixture,`"`+key+`":`,`"`+strings.ToUpper(key)+`":`,1);if _,e:=importIdentity([]byte(data));e==nil{t.Fatalf("accepted incorrect field name %s",key)}}}
func TestCreationConcurrentCompletion(t *testing.T){ctx:=context.Background();s:=createFixture(t);op,e:=s.reserve(ctx,"import");if e!=nil{t.Fatal(e)};var wg sync.WaitGroup;out:=make(chan error,2);for _,data:=range []string{importFixture,strings.Replace(importFixture,"SECRET","OTHER",1)}{wg.Add(1);go func(data string){defer wg.Done();_,e:=s.complete(ctx,op,[]byte(data));out<-e}(data)};wg.Wait();close(out);wins,conflicts:=0,0;for e:=range out{if e==nil{wins++}else if errors.Is(e,errConflict){conflicts++}else{t.Fatal(e)}};if wins!=1||conflicts!=1{t.Fatal(wins,conflicts)};rows,e:=s.published(ctx);if e!=nil||len(rows)!=1{t.Fatal(rows,e)}}
