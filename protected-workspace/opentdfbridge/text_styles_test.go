//go:build linux

package opentdfbridge

import("strings";"testing")
func TestTextStyleProfile(t *testing.T){
 raw:=strings.Replace(string(blankCreation(creationRecord{Kind:"blank-type",Workspace:"doc-1"})),`"text":""`,`"text":"A🧪B"`,1)
 for _,c:=range []struct{name,runs string;ok bool}{
 {"valid independent",`[{"kind":"family","from":0,"to":1,"value":"Georgia"},{"kind":"size","from":1,"to":3,"value":24},{"kind":"color","from":0,"to":4,"value":"#1d4ed8"},{"kind":"highlight","from":0,"to":4,"value":"#fef08a"}]`,true},
 {"touching",`[{"kind":"size","from":0,"to":1,"value":12},{"kind":"size","from":1,"to":4,"value":24}]`,true},
 {"overlap",`[{"kind":"size","from":0,"to":3,"value":12},{"kind":"size","from":1,"to":4,"value":24}]`,false},
 {"invalid font",`[{"kind":"family","from":0,"to":1,"value":"url(x)"}]`,false},
 {"invalid size",`[{"kind":"size","from":0,"to":1,"value":1000}]`,false},
 {"invalid color",`[{"kind":"color","from":0,"to":1,"value":"red;display:none"}]`,false},
 {"split surrogate",`[{"kind":"size","from":2,"to":3,"value":12}]`,false},
 {"null offset",`[{"kind":"size","from":null,"to":1,"value":12}]`,false},
 {"null array",`null`,false},
 {"empty array",`[]`,false},
 }{t.Run(c.name,func(t *testing.T){v:=strings.Replace(raw,`"text":"A🧪B"`,`"text":"A🧪B","textStyles":`+c.runs,1);if v==raw{t.Fatal("unchanged fixture")};_,_,e:=textProfile([]byte(v));if (e==nil)!=c.ok{t.Fatal(e)}})}
 t.Run("tracked change refuses styled block",func(t *testing.T){v:=strings.Replace(raw,`"text":"A🧪B"`,`"text":"A🧪B","textStyles":[{"kind":"size","from":0,"to":1,"value":12}]`,1);if _,_,e:=textProfile([]byte(v));e!=nil{t.Fatal(e)};if _,e:=replaceProposalText([]byte(v),"doc-1-paragraph",0,1,"X");e==nil{t.Fatal("accepted")}})
}
