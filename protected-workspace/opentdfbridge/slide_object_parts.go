//go:build linux

package opentdfbridge

import (
 "bytes"
 "encoding/json"
 "sort"
 "strings"
)

// Host-only basic slide profile decomposition, not renderer admission or a
// portable encoding. Reject advanced structures rather than discard them.
const slidePartsLimit = 64 * 1024 * 1024
const slidePartsCount = 4096

type slidePartKey struct { kind, slide, id string }
type slidePart struct { key slidePartKey; data []byte }
func clearSlideParts(parts []slidePart) { for _, p := range parts { clear(p.data) } }
func slideString(raw json.RawMessage) (string,bool) {
 var s string
 ok:=len(raw)>0 && raw[0]=='"' && json.Unmarshal(raw,&s)==nil
 return s,ok
}
func slideID(raw json.RawMessage)(string,bool){ s,ok:=slideString(raw);return s,ok&&textID.MatchString(s) }
func slideObject(raw []byte, fields ...string)(map[string]json.RawMessage,bool){return textObject(raw,fields...)}
func slideFields(m map[string]json.RawMessage, fields ...string)bool{
 for _,k:=range fields{if v,ok:=m[k];ok{if _,ok:=slideString(v);!ok{return false}}};return true
}
func slideNumbers(m map[string]json.RawMessage, fields ...string)bool{
 for _,k:=range fields{if v,ok:=m[k];ok{var n float64;if len(v)==0||v[0]=='n'||json.Unmarshal(v,&n)!=nil||n < -100000 || n>100000{return false}}};return true
}
func slideMarshal(v any) []byte { b,_:=json.Marshal(v);return b }
func splitSlideParts(data []byte)([]slidePart,error){
 if len(data)==0||len(data)>slidePartsLimit{return nil,errRevision}
 id,ro,e:=documentIdentity(data);if e!=nil||ro||!textID.MatchString(id)||documentFormat(data)!="bento/slides"{return nil,errRevision}
 if _,e=importIdentity(data);e!=nil{return nil,errRevision}
 root,ok:=slideObject(data,"format","version","docId","title","size","theme","modified","created","slides","assets","readonly")
 if !ok||!slideFields(root,"title","modified","created"){return nil,errRevision}
 size,ok:=slideObject(root["size"],"width","height");if !ok||len(size)!=2||!slideNumbers(size,"width","height"){return nil,errRevision}
 if raw,has:=root["theme"];has{m,ok:=slideObject(raw,"background","color","accent","fontFamily");if !ok||!slideFields(m,"background","color","accent","fontFamily"){return nil,errRevision}}
 if raw,has:=root["readonly"];has&&string(raw)!="false"{return nil,errRevision}
 var parts []slidePart
 success:=false;defer func(){if !success{clearSlideParts(parts)}}()
 remaining:=slidePartsLimit
 add:=func(k slidePartKey,b []byte)bool{if len(parts)>=slidePartsCount||len(b)==0||len(b)>remaining{return false};parts=append(parts,slidePart{k,bytes.Clone(b)});remaining-=len(b);return true}
 assetKeys:=map[string]bool{}
 if raw,has:=root["assets"];has{
  var assets map[string]json.RawMessage
  // First collect keys, then enforce exact unique keys with textObject.
  if json.Unmarshal(raw,&assets)!=nil||assets==nil||len(assets)>slidePartsCount{return nil,errRevision}
  keys:=make([]string,0,len(assets));for k:=range assets{if !textID.MatchString(k){return nil,errRevision};keys=append(keys,k)};sort.Strings(keys)
  assets,ok=slideObject(raw,keys...);if !ok{return nil,errRevision}
  for _,k:=range keys{s,ok:=slideString(assets[k]);if !ok||!strings.HasPrefix(s,"data:image/png;base64,")||len(s)==len("data:image/png;base64,"){return nil,errRevision};assetKeys[k]=true;if !add(slidePartKey{"asset","",k},assets[k]){return nil,errRevision}}
  root["assets"]=slideMarshal(keys)
 }
 var slides []json.RawMessage
 if json.Unmarshal(root["slides"],&slides)!=nil||len(slides)==0||len(slides)>slidePartsCount{return nil,errRevision}
 ids:=make([]string,0,len(slides));seen:=map[string]bool{}
 for _,raw:=range slides{
  s,ok:=slideObject(raw,"id","background","transition","name","elements","notes");if !ok||!slideFields(s,"background","transition","name"){return nil,errRevision}
  sid,ok:=slideID(s["id"]);if !ok||seen[sid]{return nil,errRevision};seen[sid]=true;ids=append(ids,sid)
  if _,ok:=slideString(s["notes"]);!ok||!add(slidePartKey{"notes",sid,""},s["notes"]){return nil,errRevision};delete(s,"notes")
  var elements []json.RawMessage
  if json.Unmarshal(s["elements"],&elements)!=nil||elements==nil||len(elements)>slidePartsCount{return nil,errRevision}
  elIDs:=make([]string,0,len(elements));elSeen:=map[string]bool{}
  for _,raw:=range elements{
   el,ok:=slideObject(raw,"id","type","x","y","w","h","rotation","opacity","locked","hidden","shape","fill","stroke","strokeWidth","radius","html","color","fontSize","fontFamily","fontWeight","align","valign","lineHeight","src","fit")
   if !ok||!slideFields(el,"shape","fill","stroke","html","color","fontFamily","align","valign","src","fit")||!slideNumbers(el,"x","y","w","h","rotation","opacity","strokeWidth","radius","fontSize","fontWeight","lineHeight"){return nil,errRevision}
   for _,k:=range []string{"locked","hidden"}{if v,has:=el[k];has&&string(v)!="true"&&string(v)!="false"{return nil,errRevision}}
   eid,ok:=slideID(el["id"]);if !ok||elSeen[eid]{return nil,errRevision};elSeen[eid]=true;elIDs=append(elIDs,eid)
   kind,ok:=slideString(el["type"]);if !ok{return nil,errRevision}
   switch kind{case "text":if _,ok:=slideString(el["html"]);!ok{return nil,errRevision};case "shape":if shape,_:=slideString(el["shape"]);shape!="rect"&&shape!="ellipse"{return nil,errRevision};case "image":src,_:=slideString(el["src"]);if !strings.HasPrefix(src,"asset:")||!assetKeys[strings.TrimPrefix(src,"asset:")]{return nil,errRevision};default:return nil,errRevision}
   if kind!="image"&&el["src"]!=nil{return nil,errRevision}
   if !add(slidePartKey{"element",sid,eid},slideMarshal(el)){return nil,errRevision}
  }
  s["elements"]=slideMarshal(elIDs)
  if !add(slidePartKey{"slide",sid,""},slideMarshal(s)){return nil,errRevision}
 }
 root["slides"]=slideMarshal(ids)
 if !add(slidePartKey{"root","",id},slideMarshal(root)){return nil,errRevision}
 success=true;return parts,nil
}

// Complete authenticated part set only. Broker must bind scope/revision and
// authorization before calling. No partial deck, no media/render admission.
func joinSlideParts(expected string,parts []slidePart)([]byte,error){
 if !textID.MatchString(expected)||len(parts)==0||len(parts)>slidePartsCount{return nil,errRevision}
 byKey:=map[slidePartKey]json.RawMessage{};remaining:=slidePartsLimit
 for _,p:=range parts{if len(p.data)==0||len(p.data)>remaining||byKey[p.key]!=nil||!validScalarJSON(p.data){return nil,errRevision};remaining-=len(p.data);byKey[p.key]=p.data}
 take:=func(k slidePartKey)json.RawMessage{b:=byKey[k];delete(byKey,k);return b}
 root,ok:=slideObject(take(slidePartKey{"root","",expected}),"format","version","docId","title","size","theme","modified","created","slides","assets","readonly");if !ok{return nil,errRevision}
 id,ok:=slideID(root["docId"]);if !ok||id!=expected{return nil,errRevision}
 if raw,has:=root["assets"];has{
  var keys []string;if json.Unmarshal(raw,&keys)!=nil||keys==nil||len(keys)>len(parts){return nil,errRevision}
  assets:=map[string]json.RawMessage{};for _,k:=range keys{b:=take(slidePartKey{"asset","",k});if b==nil{return nil,errRevision};assets[k]=b};root["assets"]=slideMarshal(assets)
 }
 var ids []string;if json.Unmarshal(root["slides"],&ids)!=nil||len(ids)==0||len(ids)>len(parts){return nil,errRevision}
 slides:=make([]json.RawMessage,0,len(ids))
 for _,sid:=range ids{
  s,ok:=slideObject(take(slidePartKey{"slide",sid,""}),"id","background","transition","name","elements");if !ok{return nil,errRevision}
  actual,ok:=slideID(s["id"]);if !ok||actual!=sid{return nil,errRevision}
  notes:=take(slidePartKey{"notes",sid,""});if notes==nil{return nil,errRevision};s["notes"]=notes
  var elIDs []string;if json.Unmarshal(s["elements"],&elIDs)!=nil||elIDs==nil||len(elIDs)>len(parts){return nil,errRevision}
  els:=make([]json.RawMessage,0,len(elIDs));for _,eid:=range elIDs{b:=take(slidePartKey{"element",sid,eid});if b==nil{return nil,errRevision};var el struct{ID string};if json.Unmarshal(b,&el)!=nil||el.ID!=eid{return nil,errRevision};els=append(els,b)};s["elements"]=slideMarshal(els);slides=append(slides,slideMarshal(s))
 }
 if len(byKey)!=0{return nil,errRevision};root["slides"]=slideMarshal(slides)
 data,e:=json.Marshal(root);if e!=nil{return nil,errRevision}
 check,e:=splitSlideParts(data);if e!=nil{clear(data);return nil,e};clearSlideParts(check);return data,nil
}
