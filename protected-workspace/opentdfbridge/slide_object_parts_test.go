//go:build linux

package opentdfbridge

import (
 "bytes"
 "context"
 "crypto/sha512"
 "encoding/json"
 "reflect"
 "testing"
)

const slidePartsFixtureJSON = `{"format":"bento/slides","version":1,"docId":"sample-deck","title":"Demo","size":{"width":1280,"height":720},"theme":{"background":"#FFFFFF","color":"#1E2A3A","accent":"#F7A600","fontFamily":"sans-serif"},"assets":{"shared":"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aJ1sAAAAASUVORK5CYII="},"slides":[{"id":"s1","background":"#FFFFFF","transition":"fade","notes":"ALICE SAMPLE NOTES","elements":[{"id":"t","type":"text","x":1,"y":2,"w":120,"h":40,"html":"Hello &amp; goodbye","fontSize":24},{"id":"i","type":"image","x":1,"y":2,"w":120,"h":40,"src":"asset:shared","fit":"contain"}]},{"id":"s2","background":"#FFFFFF","transition":"fade","notes":"Public notes","elements":[{"id":"t","type":"shape","shape":"rect","x":1,"y":2,"w":120,"h":40,"fill":"#000000"},{"id":"i","type":"image","x":1,"y":2,"w":120,"h":40,"src":"asset:shared","fit":"contain"}]}]}`
func slidePartsFixture(t *testing.T) []byte {
 t.Helper();ctx:=context.Background();svc:=publishedFixture(t);r:=createPublished(t,svc,"import",[]byte(slidePartsFixtureJSON));h:=publishedHost{svc,allowPublished,nil};s,e:=h.store(r);if e!=nil{t.Fatal(e)};b,e:=s.read(ctx,r.Revision);if e!=nil{t.Fatal(e)};return b
}
func TestPublishedSlideObjectParts(t *testing.T){
 data:=slidePartsFixture(t);parts,e:=splitSlideParts(data);if e!=nil||len(parts)!=10{t.Fatal(e,len(parts))};defer clearSlideParts(parts)
 assets:=0;for _,p:=range parts{if p.key.kind=="asset"{assets++}else if bytes.Contains(p.data,[]byte("iVBORw0KGgo")){t.Fatal("duplicate media")};if p.key!=(slidePartKey{"notes","s1",""})&&bytes.Contains(p.data,[]byte("ALICE SAMPLE NOTES")){t.Fatal("duplicate notes")}}
 if assets!=1{t.Fatal(assets)}
 got,e:=joinSlideParts("sample-deck",parts);if e!=nil{t.Fatal(e)};var a,b any;if json.Unmarshal(data,&a)!=nil||json.Unmarshal(got,&b)!=nil||!reflect.DeepEqual(a,b){t.Fatal("semantic difference")}
 rev:=append([]slidePart(nil),parts...);for i,j:=0,len(rev)-1;i<j;i,j=i+1,j-1{rev[i],rev[j]=rev[j],rev[i]};again,e:=joinSlideParts("sample-deck",rev);if e!=nil||!bytes.Equal(again,got){t.Fatal("transport order",e)}
 for _,tc:=range []struct{old,new string;key slidePartKey}{{"ALICE SAMPLE NOTES","ALICE UPDATED NOTES",slidePartKey{"notes","s1",""}},{"Hello &amp; goodbye","Updated text",slidePartKey{"element","s1","t"}}}{
  edited,e:=splitSlideParts(bytes.Replace(data,[]byte(tc.old),[]byte(tc.new),1));if e!=nil||len(edited)!=len(parts){t.Fatal(e)}
  for i,p:=range parts{if p.key!=edited[i].key||bytes.Equal(p.data,edited[i].data)==(p.key==tc.key){t.Fatal("unexpected changed object",p.key)}};clearSlideParts(edited)
 }
}
func TestPublishedSlideObjectPartsReject(t *testing.T){
 data:=slidePartsFixture(t);parts,e:=splitSlideParts(data);if e!=nil{t.Fatal(e)};defer clearSlideParts(parts)
 for _,tc:=range []struct{name string;edit func([]slidePart)[]slidePart}{
  {"missing asset",func(p []slidePart)[]slidePart{return p[1:]}},
  {"missing notes",func(p []slidePart)[]slidePart{return append(p[:1],p[2:]...)}},
  {"missing root",func(p []slidePart)[]slidePart{return p[:len(p)-1]}},
  {"duplicate",func(p []slidePart)[]slidePart{return append(p,p[0])}},
  {"extra",func(p []slidePart)[]slidePart{return append(p,slidePart{slidePartKey{"notes","unknown",""},[]byte(`"extra"`)})}},
  {"wrong element scope",func(p []slidePart)[]slidePart{p[2].key.slide="other";return p}},
  {"wrong element identity",func(p []slidePart)[]slidePart{p[2].data=bytes.Replace(p[2].data,[]byte(`"id":"t"`),[]byte(`"id":"z"`),1);return p}},
  {"bad notes",func(p []slidePart)[]slidePart{p[1].data=[]byte(`{}`);return p}},
  {"oversize",func(p []slidePart)[]slidePart{p[0].data=make([]byte,slidePartsLimit+1);return p}},
 }{t.Run(tc.name,func(t *testing.T){if b,e:=joinSlideParts("sample-deck",tc.edit(append([]slidePart(nil),parts...)));e==nil||b!=nil{t.Fatal("accepted invalid parts")}})}
 for _,tc:=range []struct{name,old,new string}{
  {"dangling asset","asset:shared","asset:missing"},
  {"remote image","asset:shared","https://example.invalid/image.png"},
  {"unsupported element",`"type":"text"`,`"type":"embed"`},
  {"unknown root field",`"title":"Demo"`,`"title":"Demo","collab":{}`},
  {"duplicate root key",`"title":"Demo"`,`"title":"Demo","title":"Other"`},
  {"unknown slide field",`"notes":"Public notes"`,`"notes":"Public notes","stateOf":"s1"`},
  {"duplicate asset",`"shared":"data:image/png`, `"shared":"x","shared":"data:image/png`},
 }{t.Run(tc.name,func(t *testing.T){if p,e:=splitSlideParts(bytes.Replace(data,[]byte(tc.old),[]byte(tc.new),1));e==nil||p!=nil{t.Fatal("accepted unsupported deck")}})}
 if b,e:=joinSlideParts("other",parts);e==nil||b!=nil{t.Fatal("wrong deck")}
}
func TestPublishedSlideObjectPartsPQ(t *testing.T){
 parts,e:=splitSlideParts(slidePartsFixture(t));if e!=nil{t.Fatal(e)};defer clearSlideParts(parts)
 p:=newPQFixtureProvider(t);alice,apub:=p.key(t,"ML-KEM-1024","slide-alice");bob,bpub:=p.key(t,"ML-KEM-1024","slide-bob")
 opened:=[]slidePart{};defer func(){clearSlideParts(opened)}();partial:=[]slidePart{}
 for _,part:=range parts{
  who,priv,pub:="bob",bob,bpub;private:=part.key==(slidePartKey{"notes","s1",""});if private{who,priv,pub="alice",alice,apub}
  scope:=objectContext{"sample",part.key.kind+":"+part.key.slide+":"+part.key.id,"fixture-revision",who,fixtureRepeat(1),fixtureRepeat(2),sha512.Sum384(pub)}
  sealed:=objectSeal(t,p,scope,pub,part.data);b,e:=objectDecrypt(t,p,sealed,priv);if e!=nil||!bytes.Equal(b,part.data){t.Fatal("round trip",e)}
  opened=append(opened,slidePart{part.key,b});if private{if b,e:=objectDecrypt(t,p,sealed,bob);e==nil||b!=nil{t.Fatal("wrong recipient")}}else{partial=append(partial,slidePart{part.key,b})}
 }
 if _,e:=joinSlideParts("sample-deck",opened);e!=nil{t.Fatal(e)};if b,e:=joinSlideParts("sample-deck",partial);e==nil||b!=nil{t.Fatal("missing notes accepted")}
}
