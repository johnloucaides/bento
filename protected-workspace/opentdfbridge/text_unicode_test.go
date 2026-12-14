package opentdfbridge
import("strings";"testing")
func TestTextScalarProfile(t *testing.T){
 raw:=string(blankCreation(creationRecord{Kind:"blank-type",Workspace:"doc-1"}))
 for _,c:=range []struct{name,value string;ok bool}{
 {"literal pair",`"text":"A🧪B"`,true},
 {"escaped pair",`"text":"A\ud83e\uddeaB"`,true},
 {"literal backslash",`"text":"\\ud800"`,true},
 {"replacement character",`"text":"\ufffd"`,true},
 {"high only",`"text":"\ud800"`,false},
 {"low only",`"text":"\udc00"`,false},
 {"high then ASCII",`"text":"\ud800x"`,false},
 {"high high",`"text":"\ud800\ud800"`,false},
 {"escaped pair with valid mark",`"text":"A\ud83e\uddeaB","marks":[{"t":"b","from":1,"to":3}]`,true},
 {"split mark start",`"text":"A🧪B","marks":[{"t":"b","from":2,"to":3}]`,false},
 {"split mark end",`"text":"A🧪B","marks":[{"t":"b","from":1,"to":2}]`,false},
 }{t.Run(c.name,func(t *testing.T){v:=strings.Replace(raw,`"text":""`,c.value,1);if v==raw{t.Fatal("fixture not replaced")};_,_,e:=textProfile([]byte(v));if (e==nil)!=c.ok{t.Fatalf("expected valid=%v got %v",c.ok,e)}})}
 t.Run("malformed title",func(t *testing.T){v:=strings.Replace(raw,`"title":"Untitled"`,`"title":"\ud800"`,1);if _,_,e:=textProfile([]byte(v));e==nil{t.Fatal("accepted")}})
 t.Run("malformed review text",func(t *testing.T){if _,ok:=textObject([]byte(`{"text":"\ud800"}`),"text");ok{t.Fatal("accepted")}})
}
