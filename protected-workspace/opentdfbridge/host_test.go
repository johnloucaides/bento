package opentdfbridge

import (
 "context"
 "encoding/json"
 "strings"
 "testing"
)
func cid(s string)string{return strings.Repeat(s,32)}
func TestCatalog(t *testing.T){
 ctx:=context.Background();records:=[]CatalogRecord{{cid("3"),"Hidden"},{cid("2"),"Deck B"},{cid("1"),"Deck A"}};calls:=0;heads:=0;revoked:=false
 c:=hostCatalog{registry:func(context.Context)([]CatalogRecord,error){return records,nil},allow:func(id string,write bool)bool{return !revoked&&id!=cid("3")&&(!write||id==cid("2"))},head:func(_ context.Context,id string)(string,error){heads++;if id==cid("3"){t.Fatal("hidden head accessed")};return cid("a"),nil},launch:func(_ context.Context,id,r,m string)error{calls++;if id!=cid("2")||r!=cid("a")||m!="edit"{t.Fatal("wrong launch")};return nil}}
 p,e:=c.list(ctx,"deck",nil,1);if e!=nil||len(p.Entries)!=1||p.Entries[0].ID!=cid("1")||p.Entries[0].CanEdit||p.Next==nil{t.Fatal(p,e)}
 p,e=c.list(ctx,"deck",p.Next,1);if e!=nil||len(p.Entries)!=1||p.Entries[0].ID!=cid("2")||!p.Entries[0].CanEdit||p.Next!=nil{t.Fatal(p,e)}
 before:=heads;for _,q:=range []struct{id,rev,mode,want string}{{cid("3"),cid("a"),"view","denied"},{cid("1"),cid("a"),"edit","denied"},{cid("2"),cid("b"),"edit","stale"},{cid("2"),cid("a"),"edit","accepted"}}{got,e:=c.open(ctx,q.id,q.rev,q.mode);if e!=nil||got!=q.want{t.Fatal(q,got,e)}};if calls!=1||heads-before!=2{t.Fatal(calls,heads-before)}
 revoked=true;p,e=c.list(ctx,"",nil,50);if e!=nil||len(p.Entries)!=0{t.Fatal(p,e)};if got,_:=c.open(ctx,cid("2"),cid("a"),"edit");got!="denied"{t.Fatal(got)}
}
func TestCatalogFailsClosed(t *testing.T){ctx:=context.Background();active:=true;c:=hostCatalog{registry:func(context.Context)([]CatalogRecord,error){return []CatalogRecord{{cid("1"),"A"}},nil},allow:func(string,bool)bool{return active},head:func(context.Context,string)(string,error){active=false;return cid("a"),nil}};p,e:=c.list(ctx,"",nil,50);if e!=nil||len(p.Entries)!=0{t.Fatal(p,e)};if _,e=c.list(ctx,"",nil,51);e==nil{t.Fatal("invalid page accepted")};c.registry=func(context.Context)([]CatalogRecord,error){return []CatalogRecord{{cid("1"),"A"},{cid("1"),"B"}},nil};if _,e=c.list(ctx,"",nil,50);e==nil{t.Fatal("duplicate accepted")}}
const documentFixture=`{"format":"bento/slides","docId":"doc-a","title":"SENSITIVE TITLE","theme":{"background":"white"},"assets":{"photo":"data:image/png;base64,SECRET","font":"data:font/woff2;base64,FONT"},"fonts":[{"family":"F","asset":"font"}],"slides":[{"id":"s1","elements":[{"id":"e1","type":"image","src":"asset:photo"},{"id":"e2","type":"text","html":"SECRET NOTE"}]}],"layouts":[{"id":"l1","elements":[{"id":"e1","type":"text","html":"layout"}]}]}`
func TestInventory(t *testing.T){rows,e:=projectInventory([]byte(documentFixture));if e!=nil||len(rows)!=10{t.Fatal(len(rows),e)};seen:=map[string]InventoryObject{};for _,o:=range rows{seen[o.ID]=o;if o.Residency!="unknown"||o.Encryption!="unknown"||o.Bytes<=0{t.Fatal(o)}};for _,o:=range rows{for _,ref:=range o.Refs{if _,ok:=seen[ref];!ok{t.Fatal("dangling ref")}}};image:=seen[logicalID("doc-a","slide","s1","element","e1")];if len(image.Refs)!=2||image.Refs[1]!=logicalID("doc-a","asset","photo"){t.Fatal(image)};b,_:=json.Marshal(rows);for _,secret:=range []string{"SECRET","SENSITIVE TITLE","data:image","FONT"}{if strings.Contains(string(b),secret){t.Fatal("payload exposed")}};again,e:=projectInventory([]byte(documentFixture));if e!=nil||again[0].ID!=rows[0].ID{t.Fatal(e)}}
func TestInventoryInvalid(t *testing.T){for _,s:=range []string{`{}`,strings.Replace(documentFixture,`"e2"`,`"e1"`,1),strings.Replace(documentFixture,`"format":`, `"collab":{},"format":`,1),strings.Replace(documentFixture,`"doc-a"`,`""`,1)}{if _,e:=projectInventory([]byte(s));e==nil{t.Fatal("invalid accepted")}}}
