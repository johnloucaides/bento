//go:build linux

package opentdfbridge

import (
 "bytes"
 "context"
 "encoding/binary"
 "encoding/json"
 "io"
 "net"
 "sync/atomic"
 "unicode/utf8"
)

// Native host owns this bridge and its already-authenticated peer. It is
// not a listener, browser binding, or a renderer-selectable role.
const graphicalRequestLimit=512*1024
const graphicalReplyLimit=4*1024*1024

type GraphicalBridge struct {
 ctx context.Context
 cancel context.CancelFunc
 broker net.Conn
 role string
 admitted func()bool
 action func(context.Context,string)string
 busy atomic.Bool
}
func newGraphicalBridge(ctx context.Context,broker net.Conn,role string,admitted func()bool,action func(context.Context,string)string)(*GraphicalBridge,error){
 if broker==nil{return nil,errPermission};if _,ok:=ctx.Deadline();!ok||ctx.Err()!=nil||admitted==nil||!admitted()||(role!="catalog"&&role!="editor"&&role!="inspector")||(role!="catalog"&&action!=nil){_ = broker.Close();return nil,errPermission}
 life,cancel:=context.WithCancel(ctx);b:=&GraphicalBridge{ctx:life,cancel:cancel,broker:broker,role:role,admitted:admitted,action:action};context.AfterFunc(life,func(){_ = broker.Close()});return b,nil
}
func(b *GraphicalBridge) Close(){if b!=nil{b.cancel();_ = b.broker.Close()}}
func(b *GraphicalBridge) Done()<-chan struct{}{return b.ctx.Done()}
// Exact case and unique keys, including parameters. No ambiguous field aliases.
func graphicalObject(raw []byte)(map[string]json.RawMessage,error){
 if !utf8.Valid(raw){return nil,errChannel};d:=json.NewDecoder(bytes.NewReader(raw));t,e:=d.Token();if e!=nil||t!=json.Delim('{'){return nil,errChannel};m:=map[string]json.RawMessage{}
 for d.More(){k,e:=d.Token();key,ok:=k.(string);if e!=nil||!ok||m[key]!=nil||len(m)>=8{return nil,errChannel};var v json.RawMessage;if d.Decode(&v)!=nil{return nil,errChannel};m[key]=v}
 if t,e=d.Token();e!=nil||t!=json.Delim('}'){return nil,errChannel};var extra any;if d.Decode(&extra)!=io.EOF{return nil,errChannel};return m,nil
}
func graphicalKeys(m map[string]json.RawMessage,keys ...string)bool{if len(m)!=len(keys){return false};for _,k:=range keys{if m[k]==nil{return false}};return true}
func graphicalParams(role,method string,p map[string]json.RawMessage)bool{
 if method=="close"{return len(p)==0}
 switch role{
 case "catalog":switch method{case "list":return graphicalKeys(p,"query","cursor","limit");case "launch":return graphicalKeys(p,"id","revision","mode");case "native.create","native.create-document","native.import":return len(p)==0}
 case "inspector":return method=="list"&&graphicalKeys(p,"revision","cursor","limit")
 case "editor":switch method{case "review.propose":return graphicalKeys(p,"base","operation","blockId","from","to","text");case "review.decide":return graphicalKeys(p,"base","operation","proposal","kind");case "review.list":return len(p)==0;case "review.create":return graphicalKeys(p,"base","operation","blockId","from","to","text");case "review.act":return graphicalKeys(p,"base","operation","thread","kind","text");case "open.begin","open.finish","commit.finish","transfer.abort":return graphicalKeys(p,"transfer");case "open.chunk":return graphicalKeys(p,"transfer","offset");case "commit.begin":return graphicalKeys(p,"transfer","base","operation","total");case "commit.chunk":return graphicalKeys(p,"transfer","offset","data")}
 };return false
}
func graphicalRead(r io.Reader)([]byte,error){var n uint32;if e:=binary.Read(r,binary.BigEndian,&n);e!=nil{return nil,e};if n==0||n>graphicalReplyLimit{return nil,errChannel};raw:=make([]byte,n);if _,e:=io.ReadFull(r,raw);e!=nil{clear(raw);return nil,e};return raw,nil}
// Exchange is invoked only by a trusted main-frame native callback. The
// supervisor must verify frame/origin and cancel on navigation or revocation.
// Caller owns returned bytes. No plaintext logging. Errors are sanitized.
func(b *GraphicalBridge) Exchange(raw []byte)([]byte,error){
 if b==nil||b.ctx.Err()!=nil{return nil,errPermission};if !b.busy.CompareAndSwap(false,true){return nil,errChannel};defer b.busy.Store(false)
 fail:=func()([]byte,error){b.Close();return nil,errChannel}
 if !b.admitted(){b.Close();return nil,errPermission};if len(raw)==0||len(raw)>graphicalRequestLimit{return fail()}
 m,e:=graphicalObject(raw);if e!=nil||!graphicalKeys(m,"id","method","params"){return fail()};var id,method string;if json.Unmarshal(m["id"],&id)!=nil||!revisionID(id)||json.Unmarshal(m["method"],&method)!=nil{return fail()};p,e:=graphicalObject(m["params"]);if e!=nil||!graphicalParams(b.role,method,p){return fail()}
 if method=="native.create"||method=="native.create-document"||method=="native.import"{
  if b.action==nil{return fail()};result:=b.action(b.ctx,method);switch result{case "published","cancelled","denied","unavailable":default:return fail()};if b.ctx.Err()!=nil||!b.admitted(){return fail()};return json.Marshal(channelResponse{ID:id,Result:result})
 }
 deadline,_:=b.ctx.Deadline();if e=b.broker.SetDeadline(deadline);e!=nil{return fail()};if e=writeFrame(b.broker,channelRequest{ID:id,Method:method,Params:m["params"]});e!=nil{return fail()}
 reply,e:=graphicalRead(b.broker);if e!=nil{return fail()};r,e:=graphicalObject(reply);var rid string;if e!=nil||json.Unmarshal(r["id"],&rid)!=nil||rid!=id||(!graphicalKeys(r,"id","result")&&!graphicalKeys(r,"id","error"))||b.ctx.Err()!=nil||!b.admitted(){clear(reply);return fail()}
 if method=="close"{var status string;if json.Unmarshal(r["result"],&status)!=nil||status!="closed"{clear(reply);return fail()};b.Close()};return reply,nil
}
