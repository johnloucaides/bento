//go:build linux

package opentdfbridge

import (
 "context"
 "encoding/base64"
 "encoding/binary"
 "encoding/json"
 "net"
 "strings"
 "testing"
 "time"
)
func TestGraphicalBridgeFullChunk(t *testing.T){
 s:=publishedFixture(t);large:=strings.Replace(publishedDoc,"SECRET TEXT",strings.Repeat("z",streamChunk+17),1);r:=createPublished(t,s,"import",[]byte(large));h:=publishedHost{s,allowPublished,nil};b:=bridgeFixture(t,"editor",func()bool{return true},nil,func(ctx context.Context,c net.Conn)error{return h.editor(ctx,r.Workspace,r.Revision,"edit",c)})
 transfer,_:=newRevisionID();p:=map[string]string{"transfer":transfer};opened:=bridgeCall(t,b,"open.begin",p).(map[string]any);total:=int(opened["total"].(float64));var data []byte
 for offset:=0;offset<total;{chunk:=bridgeCall(t,b,"open.chunk",map[string]any{"transfer":transfer,"offset":offset}).(map[string]any);part,e:=base64.StdEncoding.DecodeString(chunk["data"].(string));if e!=nil||len(part)==0{t.Fatal("invalid chunk")};data=append(data,part...);offset+=len(part)}
 if string(data)!=large{t.Fatal("open mismatch")};bridgeCall(t,b,"open.finish",p);op,_:=newRevisionID();bridgeCall(t,b,"commit.begin",map[string]any{"transfer":transfer,"base":r.Revision,"operation":op,"total":total});for offset:=0;offset<total;{end:=offset+streamChunk;if end>total{end=total};bridgeCall(t,b,"commit.chunk",map[string]any{"transfer":transfer,"offset":offset,"data":base64.StdEncoding.EncodeToString(data[offset:end])});offset=end};result:=bridgeCall(t,b,"commit.finish",p).(map[string]any);if result["kind"]!="committed"{t.Fatal(result)};bridgeCall(t,b,"close",map[string]any{})
}
func TestGraphicalBridgeBoundedReplyAndCancel(t *testing.T){
 raw,_:=json.Marshal(map[string]any{"id":strings.Repeat("a",32),"method":"list","params":map[string]any{"query":"","cursor":nil,"limit":50}})
 b:=bridgeFixture(t,"catalog",func()bool{return true},nil,func(ctx context.Context,c net.Conn)error{if _,e:=readFrame(c);e!=nil{return e};return binary.Write(c,binary.BigEndian,uint32(graphicalReplyLimit+1))});if reply,e:=b.Exchange(raw);reply!=nil||e==nil{t.Fatal("accepted oversized reply")}
 started:=make(chan struct{});b=bridgeFixture(t,"catalog",func()bool{return true},nil,func(ctx context.Context,c net.Conn)error{if _,e:=readFrame(c);e!=nil{return e};close(started);<-ctx.Done();return ctx.Err()});done:=make(chan error,1);go func(){_,e:=b.Exchange(raw);done<-e}();<-started;if _,e:=b.Exchange(raw);e==nil{t.Fatal("accepted concurrent request")};b.Close();select{case e:=<-done:if e==nil{t.Fatal("accepted cancelled exchange")};case <-time.After(time.Second):t.Fatal("exchange did not terminate")}
}
