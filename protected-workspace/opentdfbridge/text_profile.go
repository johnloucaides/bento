package opentdfbridge

import (
	"bytes"
	"encoding/json"
	"io"
	"regexp"
	"strconv"
	"unicode/utf16"
	"unicode/utf8"
)

// Go's JSON decoder replaces unpaired escaped surrogates with U+FFFD.
// Refuse that lossy normalization before decoding any protected text object.
func validScalarJSON(data []byte) bool {
 if !utf8.Valid(data){return false}
 for i:=0;i<len(data);i++{
  if data[i]!='\\'{continue}
  i++;if i>=len(data){return false};if data[i]!='u'{continue}
  if i+4>=len(data){return false}
  n,e:=strconv.ParseUint(string(data[i+1:i+5]),16,16);if e!=nil{return false};i+=4
  if n>=0xdc00&&n<=0xdfff{return false}
  if n>=0xd800&&n<=0xdbff{
   if i+6>=len(data)||data[i+1]!='\\'||data[i+2]!='u'{return false}
   low,e:=strconv.ParseUint(string(data[i+3:i+7]),16,16);if e!=nil||low<0xdc00||low>0xdfff{return false};i+=6
  }
 }
 return true
}
func textBoundary(units []uint16,n int)bool{
 return n>=0&&n<=len(units)&&(n==0||n==len(units)||units[n]<0xdc00||units[n]>0xdfff)
}

// Exact, case-sensitive objects, including nested objects: no duplicate keys
// or unknown fields. The renderer profile is deliberately a small subset of
// Bento Type, not a general import or sanitization mechanism.
func textObject(data []byte, allowed ...string) (map[string]json.RawMessage, bool) {
	if !validScalarJSON(data) { return nil,false }
	d := json.NewDecoder(bytes.NewReader(data))
	t, e := d.Token()
	if e != nil || t != json.Delim('{') { return nil, false }
	m := map[string]json.RawMessage{}
	for d.More() {
		k, e := d.Token()
		key, ok := k.(string)
		if e != nil || !ok || m[key] != nil { return nil, false }
		found := false
		for _, a := range allowed { if a == key { found = true; break } }
		if !found { return nil, false }
		var raw json.RawMessage
		if d.Decode(&raw) != nil { return nil, false }
		m[key] = raw
	}
	t, e = d.Token()
	if e != nil || t != json.Delim('}') { return nil, false }
	var extra any
	if d.Decode(&extra) != io.EOF { return nil, false }
	return m, true
}
var textID = regexp.MustCompile("^[a-zA-Z0-9_-]{1,128}$")
func textString(raw json.RawMessage, max int) (string, bool) {
	var s string
	if len(raw)==0 || raw[0]!='"' || json.Unmarshal(raw,&s)!=nil || len(utf16.Encode([]rune(s)))>max { return "",false }
	return s,true
}
func textProfile(data []byte) (string, bool, error) {
	bad := func()(string,bool,error){ return "",false,errChannel }
	// Every valid UTF-16 code unit uses at most three UTF-8 bytes.
	if len(data)==0 || len(data)>6_000_000 || !utf8.Valid(data) || len(utf16.Encode([]rune(string(data))))>2_000_000 { return bad() }
	m,ok:=textObject(data,"format","version","docId","title","page","body","footnotes","revisions","signatures","readonly")
	if !ok { return bad() }
	f,ok:=textString(m["format"],32); if !ok || f!="bento/type" { return bad() }
	var version int
	if json.Unmarshal(m["version"],&version)!=nil || version!=1 { return bad() }
	id,ok:=textString(m["docId"],128); if !ok || !textID.MatchString(id) { return bad() }
	if _,ok=textString(m["title"],256); !ok { return bad() }
	p,ok:=textObject(m["page"],"width","height","marginX","marginTop","marginBottom","header","footer","numbering"); if !ok { return bad() }
	var width,height int
	if json.Unmarshal(p["width"],&width)!=nil||json.Unmarshal(p["height"],&height)!=nil{return bad()}
	if width>height{width,height=height,width}
	if !(width==816&&(height==1056||height==1344)||width==794&&height==1123){return bad()}
	for _,key:=range []string{"marginX","marginTop","marginBottom"}{
		var n int
		if json.Unmarshal(p[key],&n)!=nil{return bad()}
		switch n{case 24,48,72,96,104,120,144:default:return bad()}
	}
	for _,key:=range []string{"header","footer"}{
		if raw:=p[key];raw!=nil{v,ok:=textString(raw,128);if !ok{return bad()};for _,r:=range v{if r<=0x1f||r>=0x7f&&r<=0x9f||r>=0x2028&&r<=0x202e||r>=0x2066&&r<=0x2069{return bad()}}}
	}
	if raw:=p["numbering"];raw!=nil{v,ok:=textString(raw,6);if !ok{return bad()};switch v{case "none","number","total":default:return bad()}}
	for _,k:=range []string{"footnotes","signatures"} { if _,ok=textObject(m[k]); !ok { return bad() } }
	var revisions []json.RawMessage
	if json.Unmarshal(m["revisions"],&revisions)!=nil || revisions==nil || len(revisions)!=0 { return bad() }
	var blocks []json.RawMessage
	if json.Unmarshal(m["body"],&blocks)!=nil || len(blocks)==0 || len(blocks)>1000 { return bad() }
	seen:=map[string]bool{}
 tables:=map[string]bool{};table:="";cols,count:=0,0;head:=false
 finish:=func()bool{return table==""||(count%cols==0&&count/cols<=50)}
	for _,raw:=range blocks {
		b,ok:=textObject(raw,"id","kind","text","marks","cell","align","lh","sb","sa","textStyles"); if !ok { return bad() }
		bid,ok:=textString(b["id"],128); if !ok || !textID.MatchString(bid) || seen[bid] { return bad() };seen[bid]=true
		k,ok:=textString(b["kind"],8); if !ok { return bad() }
		switch k { case "para","h1","h2","h3","quote","ul","ol","cell": default:return bad() }
		if k=="cell" {
   c,ok:=textObject(b["cell"],"table","cols","head");if !ok{return bad()}
   tid,ok:=textString(c["table"],128);if !ok||!textID.MatchString(tid){return bad()}
   var n int;if json.Unmarshal(c["cols"],&n)!=nil||n<1||n>10{return bad()}
   h:=false;if raw:=c["head"];raw!=nil{if !bytes.Equal(raw,[]byte("true"))&&!bytes.Equal(raw,[]byte("false")){return bad()};h=bytes.Equal(raw,[]byte("true"))}
   if tid!=table{if !finish()||tables[tid]{return bad()};tables[tid]=true;table=tid;cols=n;count=0;head=h}
   if n!=cols||h!=(head&&count<cols){return bad()};count++
  }else{if b["cell"]!=nil||!finish(){return bad()};table="";cols,count=0,0}
  if raw:=b["align"];raw!=nil{a,ok:=textString(raw,8);if !ok{return bad()};switch a{case "left","center","right","justify":default:return bad()}}
  for key,choices:=range map[string][]float64{"lh":{1,1.15,1.5,2},"sb":{0,6,12,18,24,36,48,72,96},"sa":{0,6,12,18,24,36,48,72,96}}{
   if raw:=b[key];raw!=nil{
    if k=="cell"&&key!="lh"{return bad()}
    var n *float64;if json.Unmarshal(raw,&n)!=nil||n==nil{return bad()};found:=false;for _,v:=range choices{if *n==v{found=true;break}};if !found{return bad()}
   }
  }
  text,ok:=textString(b["text"],100_000); if !ok { return bad() }
  if raw:=b["textStyles"];raw!=nil&&!validTextStyles(raw,text){return bad()}
		if raw:=b["marks"];raw!=nil {
			var marks []json.RawMessage
			if json.Unmarshal(raw,&marks)!=nil||len(marks)==0||len(marks)>256{return bad()}
			units:=utf16.Encode([]rune(text))
			for _,raw:=range marks {
				m,ok:=textObject(raw,"t","from","to");if !ok{return bad()}
				kind,ok:=textString(m["t"],4);if !ok{return bad()}
				switch kind{case "b","i","u","s","code":default:return bad()}
				var from,to int
				if len(m["from"])==0||len(m["to"])==0||bytes.Equal(m["from"],[]byte("null"))||bytes.Equal(m["to"],[]byte("null"))||json.Unmarshal(m["from"],&from)!=nil||json.Unmarshal(m["to"],&to)!=nil||from>=to||!textBoundary(units,from)||!textBoundary(units,to){return bad()}
			}
		}
	}
	if !finish(){return bad()};for tid:=range tables{if seen[tid]{return bad()}}
 ro:=false
	if raw:=m["readonly"]; raw!=nil {
		if !bytes.Equal(raw,[]byte("true")) && !bytes.Equal(raw,[]byte("false")) { return bad() }
		ro=bytes.Equal(raw,[]byte("true"))
	}
	return id,ro,nil
}

// Only preset range attributes, with independent nonoverlapping runs per kind.
func validTextStyles(raw json.RawMessage,text string)bool{
 var runs []json.RawMessage;if json.Unmarshal(raw,&runs)!=nil||len(runs)==0||len(runs)>256{return false}
 units:=utf16.Encode([]rune(text));type span struct{from,to int};groups:=map[string][]span{}
 for _,raw:=range runs{
  r,ok:=textObject(raw,"kind","from","to","value");if !ok{return false}
  kind,ok:=textString(r["kind"],16);if !ok{return false}
  var from,to *int;if json.Unmarshal(r["from"],&from)!=nil||json.Unmarshal(r["to"],&to)!=nil||from==nil||to==nil||*from>=*to||!textBoundary(units,*from)||!textBoundary(units,*to){return false}
  for _,s:=range groups[kind]{if *from<s.to&&*to>s.from{return false}};groups[kind]=append(groups[kind],span{*from,*to})
  if kind=="size"{var n *int;if json.Unmarshal(r["value"],&n)!=nil||n==nil{return false};switch *n{case 8,10,12,14,16,18,20,24,28,32,36,48,72:default:return false};continue}
  v,ok:=textString(r["value"],32);if !ok{return false};allowed:=false
  switch kind{
  case "family":for _,a:=range []string{"serif","sans-serif","monospace","Arial","Georgia","Verdana"}{if v==a{allowed=true}}
  case "color":for _,a:=range []string{"#181818","#444444","#991b1b","#9a3412","#166534","#1d4ed8","#6b21a8","#ffffff"}{if v==a{allowed=true}}
  case "highlight":for _,a:=range []string{"#fef08a","#bbf7d0","#bfdbfe","#fecdd3","#fed7aa","#e9d5ff","#e5e7eb"}{if v==a{allowed=true}}
  default:return false
  };if !allowed{return false}
 };return true
}

func documentFormat(data []byte) string {
	var d map[string]json.RawMessage
	if json.Unmarshal(data,&d)!=nil { return "" }
	var format string
	if json.Unmarshal(d["format"],&format)!=nil { return "" }
	return format
}
