package opentdfbridge

import (
 "context"
 "unicode/utf8"
)

func (s *editorChannel) stream(ctx context.Context,q channelRequest)(any,string){
 t:=&s.transfer
 denied:=func()(any,string){t.reset();if q.Method=="commit.begin"||q.Method=="commit.chunk"||q.Method=="commit.finish"{return map[string]string{"kind":"denied"},""};return nil,"denied"}
 if !s.allow(false){return denied()}
 if ctx.Err()!=nil{t.reset();return nil,"unavailable"}
 switch q.Method{
 case "transfer.abort":
  var p struct{Transfer string};if exactJSON(q.Params,&p)!=nil||!catalogID(p.Transfer)||(t.id!=""&&t.id!=p.Transfer){return nil,"invalid"};t.reset();return "aborted",""
 case "open.begin":
  var p struct{Transfer string};if exactJSON(q.Params,&p)!=nil||!catalogID(p.Transfer)||(s.opened&&!s.needsReload)||t.id!=""{return nil,"invalid"}
  b,e:=s.revisions.Read(ctx,s.revision);if e!=nil{return nil,"unavailable"}
  if len(b)>streamLimit||!utf8.Valid(b){clear(b);return nil,"invalid"}
  id,ro,e:=documentIdentity(b);if e!=nil||id!=s.documentID||(s.format!=""&&s.format!=documentFormat(b)){clear(b);return nil,"invalid"}
  if !s.allow(false){clear(b);return denied()};if ro||!s.allow(true){s.mode="view"};s.format=documentFormat(b)
  if t.beginRead(p.Transfer,b)!=nil{clear(b);return nil,"invalid"}
  return map[string]any{"transfer":t.id,"total":t.total,"revision":s.revision,"documentId":id,"mode":s.mode},""
 case "open.chunk":
  var p struct{Transfer string;Offset int};if exactJSON(q.Params,&p)!=nil{return nil,"invalid"};b,e:=t.read(p.Transfer,p.Offset);if e!=nil{return nil,"invalid"};if !s.allow(false){return denied()}
  return map[string]any{"transfer":t.id,"offset":p.Offset,"data":b},""
 case "open.finish":
  var p struct{Transfer string};if exactJSON(q.Params,&p)!=nil||!t.complete(p.Transfer,"read"){return nil,"invalid"};t.reset();s.opened=true;s.needsReload=false;return "opened",""
 case "commit.begin":
  if !s.opened||s.needsReload||s.mode!="edit"||!s.allow(true){return denied()}
  var p struct{Transfer,Base,Operation string;Total int};if exactJSON(q.Params,&p)!=nil||!catalogID(p.Base)||!catalogID(p.Operation){return nil,"invalid"}
  if p.Base!=s.revision&&(p.Base!=s.lastBase||p.Operation!=s.lastOperation){return map[string]string{"kind":"conflict"},""}
  if t.beginWrite(p.Transfer,p.Base,p.Operation,p.Total)!=nil{return nil,"invalid"};return map[string]any{"kind":"ready","transfer":t.id},""
 case "commit.chunk":
  if !s.opened||s.needsReload||s.mode!="edit"||!s.allow(true){return denied()}
  var p struct{Transfer string;Offset int;Data []byte};if exactJSON(q.Params,&p)!=nil{return nil,"invalid"};defer clear(p.Data)
  if t.write(p.Transfer,p.Offset,p.Data)!=nil{return nil,"invalid"};if !s.allow(false)||!s.allow(true){return denied()};return map[string]any{"kind":"staged","transfer":t.id,"offset":t.offset},""
 case "commit.finish":
  if !s.opened||s.needsReload||s.mode!="edit"||!s.allow(true){return denied()}
  var p struct{Transfer string};if exactJSON(q.Params,&p)!=nil||!t.complete(p.Transfer,"write"){return nil,"invalid"}
  defer t.reset();if !utf8.Valid(t.data){return nil,"invalid"};return s.commitData(ctx,t.base,t.operation,t.data)
 default:return nil,"denied"
 }
}
