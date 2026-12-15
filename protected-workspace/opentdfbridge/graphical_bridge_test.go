//go:build linux

package opentdfbridge

import (
 "context"
 "encoding/base64"
 "encoding/json"
 "net"
 "strings"
 "sync/atomic"
 "testing"
 "time"
)
func bridgeFixture(t *testing.T,role string,allow func()bool,action func(context.Context,string)string,serve func(context.Context,net.Conn)error)*GraphicalBridge{
 t.Helper();ctx,cancel:=context.WithTimeout(context.Background(),5*time.Second);t.Cleanup(cancel);a,z:=net.Pipe();b,e:=newGraphicalBridge(ctx,a,role,allow,action);if e!=nil{t.Fatal(e)};done:=make(chan error,1);go func(){defer z.Close();done<-serve(b.ctx,z)}();t.Cleanup(func(){b.Close();select{case <-done:case <-time.After(time.Second):t.Error("broker did not stop")}});return b
}
func bridgeCall(t *testing.T,b *GraphicalBridge,method string,p any)any{t.Helper();id,_:=newRevisionID();raw,_:=json.Marshal(map[string]any{"id":id,"method":method,"params":p});reply,e:=b.Exchange(raw);if e!=nil{t.Fatal(method,e)};var r channelResponse;if json.Unmarshal(reply,&r)!=nil||r.ID!=id||r.Error!=""{t.Fatal(method,r.Error)};return r.Result}
func TestGraphicalBridgeWorkflow(t *testing.T){ctx:=context.Background();s:=publishedFixture(t);r:=createPublished(t,s,"import",[]byte(publishedDoc));h:=publishedHost{s,allowPublished,func(context.Context,PublishedLaunch)error{return nil}};yes:=func()bool{return true}
 catalog:=bridgeFixture(t,"catalog",yes,nil,func(ctx context.Context,c net.Conn)error{return serveScoped(ctx,c,h,nil,nil)});p:=bridgeCall(t,catalog,"list",map[string]any{"query":"","cursor":nil,"limit":50}).(map[string]any);if len(p["entries"].([]any))!=1{t.Fatal(p)};if bridgeCall(t,catalog,"launch",map[string]string{"id":r.Workspace,"revision":r.Revision,"mode":"edit"})!="accepted"{t.Fatal("launch")};bridgeCall(t,catalog,"close",map[string]any{})
 editor:=bridgeFixture(t,"editor",yes,nil,func(ctx context.Context,c net.Conn)error{return h.editor(ctx,r.Workspace,r.Revision,"edit",c)});transfer,_:=newRevisionID();param:=map[string]string{"transfer":transfer};bridgeCall(t,editor,"open.begin",param);chunk:=bridgeCall(t,editor,"open.chunk",map[string]any{"transfer":transfer,"offset":0}).(map[string]any);data,e:=base64.StdEncoding.DecodeString(chunk["data"].(string));if e!=nil||string(data)!=publishedDoc{t.Fatal("open")};bridgeCall(t,editor,"open.finish",param);op,_:=newRevisionID();changed:=strings.Replace(publishedDoc,"SECRET TEXT","EDITED TEXT",1);bridgeCall(t,editor,"commit.begin",map[string]any{"transfer":transfer,"base":r.Revision,"operation":op,"total":len(changed)});bridgeCall(t,editor,"commit.chunk",map[string]any{"transfer":transfer,"offset":0,"data":base64.StdEncoding.EncodeToString([]byte(changed))});saved:=bridgeCall(t,editor,"commit.finish",param).(map[string]any);if saved["kind"]!="committed"{t.Fatal(saved)};rev:=saved["revision"].(string);bridgeCall(t,editor,"close",map[string]any{});snap,e:=h.inventory(ctx,r.Workspace,rev);if e!=nil{t.Fatal(e)};inspector:=bridgeFixture(t,"inspector",yes,nil,func(ctx context.Context,c net.Conn)error{return serveScoped(ctx,c,nil,nil,snap)});page:=bridgeCall(t,inspector,"list",map[string]any{"revision":rev,"cursor":nil,"limit":50}).(map[string]any);if len(page["objects"].([]any))!=3{t.Fatal(page)};bridgeCall(t,inspector,"close",map[string]any{})
}
func TestGraphicalBridgeRejectsAmbiguousRequests(t *testing.T){id:=strings.Repeat("a",32);for _,raw:=range []string{`{"id":"`+id+`","method":"open","params":{}}`,`{"id":"`+id+`","method":"list","method":"launch","params":{}}`,`{"id":"`+id+`","method":"list","params":{"query":"","cursor":null,"limit":50,"Limit":50}}`,`{"id":"`+id+`","method":"native.import","params":{"path":"/tmp/file"}}`,strings.Repeat("x",graphicalRequestLimit+1)}{b:=bridgeFixture(t,"catalog",func()bool{return true},nil,func(ctx context.Context,c net.Conn)error{buf:=make([]byte,1);n,_:=c.Read(buf);if n!=0{t.Error("forwarded invalid message")};return nil});if _,e:=b.Exchange([]byte(raw));e==nil{t.Fatal("accepted invalid request")};select{case <-b.Done():default:t.Fatal("not closed")}}}
func TestGraphicalBridgeNativeActions(t *testing.T){var calls atomic.Int32;b:=bridgeFixture(t,"catalog",func()bool{return true},func(_ context.Context,method string)string{calls.Add(1);if method=="native.import"{return "cancelled"};return "published"},func(ctx context.Context,c net.Conn)error{buf:=make([]byte,1);n,_:=c.Read(buf);if n!=0{t.Error("native action reached broker")};return nil});if bridgeCall(t,b,"native.create",map[string]any{})!="published"||bridgeCall(t,b,"native.import",map[string]any{})!="cancelled"||calls.Load()!=2{t.Fatal("native action")}}
func TestGraphicalBridgeRevocationAndReply(t *testing.T){var active atomic.Bool;active.Store(true);b:=bridgeFixture(t,"catalog",active.Load,nil,func(ctx context.Context,c net.Conn)error{_,e:=readFrame(c);if e!=nil{return e};active.Store(false);return writeFrame(c,channelResponse{ID:strings.Repeat("a",32),Result:"secret"})});raw:=[]byte(`{"id":"`+strings.Repeat("a",32)+`","method":"list","params":{"query":"","cursor":null,"limit":50}}`);if reply,e:=b.Exchange(raw);e==nil||reply!=nil{t.Fatal("revoked reply released")};active.Store(true);b=bridgeFixture(t,"catalog",active.Load,nil,func(ctx context.Context,c net.Conn)error{_,e:=readFrame(c);if e!=nil{return e};return writeFrame(c,channelResponse{ID:strings.Repeat("b",32),Result:"secret"})});if reply,e:=b.Exchange(raw);e==nil||reply!=nil{t.Fatal("wrong correlation released")}}

func TestGraphicalDocumentActionScope(t *testing.T){
 if !graphicalParams("catalog","native.create-document",map[string]json.RawMessage{}){t.Fatal("catalog denied")}
 for _,role:=range []string{"editor","inspector"}{if graphicalParams(role,"native.create-document",map[string]json.RawMessage{}){t.Fatal("wrong role")}}
 if graphicalParams("catalog","native.create-document",map[string]json.RawMessage{"format":json.RawMessage("\"bento/type\"")}){t.Fatal("accepted argument")}
 calls:=0
 b:=bridgeFixture(t,"catalog",func()bool{return true},func(_ context.Context,method string)string{calls++;if method!="native.create-document"{t.Error(method)};return "published"},func(_ context.Context,c net.Conn)error{buf:=make([]byte,1);n,_:=c.Read(buf);if n!=0{t.Error("forwarded native action")};return nil})
 if bridgeCall(t,b,"native.create-document",map[string]any{})!="published"||calls!=1{t.Fatal("action")}
}
