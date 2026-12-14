package opentdfbridge

import (
	"bytes"
	"encoding/json"
	"io"
	"regexp"
	"unicode/utf16"
	"unicode/utf8"
)

// Exact, case-sensitive objects, including nested objects: no duplicate keys
// or unknown fields. The renderer profile is deliberately a small subset of
// Bento Type, not a general import or sanitization mechanism.
func textObject(data []byte, allowed ...string) (map[string]json.RawMessage, bool) {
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
	p,ok:=textObject(m["page"],"width","height","marginX","marginTop","marginBottom"); if !ok { return bad() }
	for k,want:=range map[string]int{"width":816,"height":1056,"marginX":104,"marginTop":104,"marginBottom":104} {
		var n int
		if json.Unmarshal(p[k],&n)!=nil || n!=want { return bad() }
	}
	for _,k:=range []string{"footnotes","signatures"} { if _,ok=textObject(m[k]); !ok { return bad() } }
	var revisions []json.RawMessage
	if json.Unmarshal(m["revisions"],&revisions)!=nil || revisions==nil || len(revisions)!=0 { return bad() }
	var blocks []json.RawMessage
	if json.Unmarshal(m["body"],&blocks)!=nil || len(blocks)==0 || len(blocks)>1000 { return bad() }
	seen:=map[string]bool{}
 tables:=map[string]bool{};table:="";cols,count:=0,0;head:=false
 finish:=func()bool{return table==""||(count%cols==0&&count/cols<=50)}
	for _,raw:=range blocks {
		b,ok:=textObject(raw,"id","kind","text","marks","cell"); if !ok { return bad() }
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
  text,ok:=textString(b["text"],100_000); if !ok { return bad() }
		if raw:=b["marks"];raw!=nil {
			var marks []json.RawMessage
			if json.Unmarshal(raw,&marks)!=nil||len(marks)==0||len(marks)>256{return bad()}
			length:=len(utf16.Encode([]rune(text)))
			for _,raw:=range marks {
				m,ok:=textObject(raw,"t","from","to");if !ok{return bad()}
				kind,ok:=textString(m["t"],4);if !ok{return bad()}
				switch kind{case "b","i","u","s","code":default:return bad()}
				var from,to int
				if len(m["from"])==0||len(m["to"])==0||bytes.Equal(m["from"],[]byte("null"))||bytes.Equal(m["to"],[]byte("null"))||json.Unmarshal(m["from"],&from)!=nil||json.Unmarshal(m["to"],&to)!=nil||from<0||from>=to||to>length{return bad()}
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

func documentFormat(data []byte) string {
	var d map[string]json.RawMessage
	if json.Unmarshal(data,&d)!=nil { return "" }
	var format string
	if json.Unmarshal(d["format"],&format)!=nil { return "" }
	return format
}
