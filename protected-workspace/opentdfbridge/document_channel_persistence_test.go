//go:build linux

package opentdfbridge
import("bytes";"context";"crypto/aes";"crypto/cipher";"crypto/rand";"encoding/base64";"encoding/json";"net";"os";"testing";"time")
type channelDisk struct{*revisionStore}
func(s channelDisk)Read(c context.Context,id string)([]byte,error){return s.read(c,id)}
func(s channelDisk)Commit(c context.Context,b,o string,d []byte)(string,error){return s.commit(c,b,o,d)}
// Exercise actual scoped framing, transfer state, review transactions and disk
// persistence without the production SDK. Cipher and subjects are synthetic.
func TestScopedDocumentDisk(t *testing.T){
 ctx,cancel:=context.WithTimeout(context.Background(),10*time.Second);defer cancel()
 key:=make([]byte,32);if _,e:=rand.Read(key);e!=nil{t.Fatal(e)};block,e:=aes.NewCipher(key);if e!=nil{t.Fatal(e)};a,e:=cipher.NewGCM(block);if e!=nil{t.Fatal(e)}
 op:=func()string{x,e:=newRevisionID();if e!=nil{t.Fatal(e)};return x};yes:=func()bool{return true};allow:=func(bool)bool{return true}
 root:=t.TempDir();if e=os.Chmod(root,0700);e!=nil{t.Fatal(e)};s,e:=openRevisionPersistence(root,op(),"alice",reviewQualificationCipher{a},allow);if e!=nil{t.Fatal(e)}
 data:=[]byte(`{"format":"bento/type","version":1,"docId":"doc-1","title":"Test","page":{"width":816,"height":1056,"marginX":104,"marginTop":104,"marginBottom":104},"body":[{"id":"p","kind":"para","text":"alpha beta"}],"footnotes":{},"revisions":[],"signatures":{}}`)
 head,e:=s.commit(ctx,"",op(),data);if e!=nil{t.Fatal(e)}
 ed:=&editorChannel{revisions:channelDisk{s},revision:head,documentID:"doc-1",format:"bento/type",mode:"edit",allow:allow,review:&scopedReview{list:func(c context.Context,r string)(ReviewSnapshot,error){return s.reviewSnapshot(c,r,yes)},create:func(c context.Context,q CommentRequest)(CommentReceipt,error){return s.createComment(c,q,yes)},act:func(c context.Context,q ReviewActionRequest)(CommentReceipt,error){return s.actOnReview(c,q,yes)},change:func(c context.Context,q ChangeRequest)(CommentReceipt,error){return s.actOnChange(c,q,yes)}}}
 client,server:=net.Pipe();defer client.Close();_ = client.SetDeadline(time.Now().Add(10*time.Second));done:=make(chan error,1);go func(){done<-serveScoped(ctx,server,nil,ed,nil)}()
 rpc:=func(m string,p map[string]any)channelResponse{t.Helper();b,e:=json.Marshal(p);if e!=nil{t.Fatal(e)};id:=op();if e=writeFrame(client,channelRequest{ID:id,Method:m,Params:b});e!=nil{t.Fatal(e)};raw,e:=readFrame(client);if e!=nil{t.Fatal(e)};var r channelResponse;if e=json.Unmarshal(raw,&r);e!=nil||r.ID!=id{t.Fatal(r,e)};return r}
 result:=func(r channelResponse)map[string]any{t.Helper();if r.Error!=""{t.Fatalf("rpc failed: %s",r.Error)};v,ok:=r.Result.(map[string]any);if !ok{t.Fatal(r)};return v}
 committed:=func(r channelResponse)string{t.Helper();v:=result(r);if v["kind"]!="committed"{t.Fatal(v)};return v["revision"].(string)}
 check:=func(name string, f func()) { t.Run(name,func(t *testing.T){f()}) }
 check("unopened review denied",func(){if r:=rpc("review.list",map[string]any{});r.Error!="denied"{t.Fatal(r)}})
 reload:=func(rev string)[]byte{t.Helper();transfer:=op();v:=result(rpc("open.begin",map[string]any{"transfer":transfer}));if v["revision"]!=rev{t.Fatal(v)};var buf []byte;for len(buf)<int(v["total"].(float64)){c:=result(rpc("open.chunk",map[string]any{"transfer":transfer,"offset":len(buf)}));b,e:=base64.StdEncoding.DecodeString(c["data"].(string));if e!=nil{t.Fatal(e)};buf=append(buf,b...)};if r:=rpc("open.finish",map[string]any{"transfer":transfer});r.Result!="opened"||r.Error!=""{t.Fatal(r)};return buf}
 check("initial stream opens correct bytes",func(){if !bytes.Equal(reload(head),data){t.Fatal("wrong bytes")}})
 comment:=map[string]any{"base":head,"operation":op(),"blockId":"p","from":6,"to":10,"text":"comment"}
 check("forged author denied",func(){comment["author"]="bob";if r:=rpc("review.create",comment);r.Error!="invalid"{t.Fatal(r)};delete(comment,"author")})
 check("comment creates revision",func(){head=committed(rpc("review.create",comment));v:=result(rpc("review.list",map[string]any{}));if v["Revision"]!=head||len(v["Threads"].([]any))!=1{t.Fatal(v)}})
 check("historical selector denied",func(){if r:=rpc("review.list",map[string]any{"revision":head});r.Error!="invalid"{t.Fatal(r)}})
 proposal:=map[string]any{"base":head,"operation":op(),"blockId":"p","from":6,"to":10,"text":"gamma"}
 var accepted string
 check("proposal and acceptance",func(){head=committed(rpc("review.propose",proposal));accepted=committed(rpc("review.decide",map[string]any{"base":head,"operation":op(),"proposal":head,"kind":"change.accept"}))})
 check("legacy save blocked",func(){v:=result(rpc("commit",map[string]any{"base":accepted,"operation":op(),"json":string(data)}));if v["kind"]!="denied"{t.Fatal(v)}})
 check("stream save blocked",func(){v:=result(rpc("commit.begin",map[string]any{"base":accepted,"operation":op(),"transfer":op(),"total":len(data)}));if v["kind"]!="denied"{t.Fatal(v)}})
 check("other reviews blocked until reload",func(){if r:=rpc("review.list",map[string]any{});r.Error!="denied"{t.Fatal(r)}})
 check("aborted partial reload stays blocked",func(){transfer:=op();result(rpc("open.begin",map[string]any{"transfer":transfer}));if r:=rpc("transfer.abort",map[string]any{"transfer":transfer});r.Result!="aborted"{t.Fatal(r)};if v:=result(rpc("commit",map[string]any{"base":accepted,"operation":op(),"json":string(data)}));v["kind"]!="denied"{t.Fatal(v)}})
 check("reload accepted content",func(){data=reload(accepted);if !bytes.Contains(data,[]byte(`"text":"alpha gamma"`)){t.Fatal(string(data))}})
 check("accepted snapshot after reload",func(){v:=result(rpc("review.list",map[string]any{}));p:=v["Proposals"].([]any)[0].(map[string]any);if p["Outcome"]!="change.accept"||v["Revision"]!=accepted{t.Fatal(v)}})
 check("save resumes after complete reload",func(){head=committed(rpc("commit",map[string]any{"base":accepted,"operation":op(),"json":string(data)}))})
 check("close cleanly",func(){if r:=rpc("close",map[string]any{});r.Result!="closed"{t.Fatal(r)};if e:=<-done;e!=nil{t.Fatal(e)}})
}
