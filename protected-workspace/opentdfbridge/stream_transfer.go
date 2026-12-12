package opentdfbridge

import "errors"

const streamChunk = 256 * 1024
const streamLimit = 256*1024*1024 - 65536

var errTransfer = errors.New("invalid document transfer")

// One transfer per scoped editor connection. Bytes are never staged on disk.
// The owner must call reset on close/revocation, and enforce session quotas.
type documentTransfer struct {
 id, direction, base, operation string
 data []byte
 offset, total int
}
func (t *documentTransfer) reset(){clear(t.data);*t=documentTransfer{}}
func (t *documentTransfer) beginRead(id string,data []byte)error{
 if t.id!=""||!catalogID(id)||len(data)==0||len(data)>streamLimit{return errTransfer}
 *t=documentTransfer{id:id,direction:"read",data:data,total:len(data)};return nil
}
func (t *documentTransfer) beginWrite(id,base,op string,total int)error{
 if t.id!=""||!catalogID(id)||!catalogID(base)||!catalogID(op)||total<1||total>streamLimit{return errTransfer}
 *t=documentTransfer{id:id,direction:"write",base:base,operation:op,total:total};return nil
}
func (t *documentTransfer) count()int{n:=t.total-t.offset;if n>streamChunk{return streamChunk};return n}
func (t *documentTransfer) read(id string,offset int)([]byte,error){
 if t.direction!="read"||id!=t.id||offset!=t.offset||t.count()<=0{return nil,errTransfer}
 end:=offset+t.count();b:=t.data[offset:end];t.offset=end;return b,nil
}
func (t *documentTransfer) write(id string,offset int,b []byte)error{
 if t.direction!="write"||id!=t.id||offset!=t.offset||t.count()<=0||len(b)!=t.count(){return errTransfer}
 // Allocate on first valid chunk, not just an advertised length. Fixed
 // capacity avoids growth copies; host-wide quotas are still necessary.
 if t.data==nil{t.data=make([]byte,0,t.total)}
 t.data=append(t.data,b...);t.offset+=len(b);return nil
}
func (t *documentTransfer) complete(id,direction string)bool{return t.id==id&&id!=""&&t.direction==direction&&t.total>0&&t.offset==t.total}
