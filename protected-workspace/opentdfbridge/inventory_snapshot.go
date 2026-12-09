package opentdfbridge

import (
 "context"
 "crypto/rand"
 "encoding/hex"
 "strconv"
 "strings"
 "sync"
)

// Snapshot retains metadata only. It is tied to one committed revision and
// one host session; a pending renderer edit is not part of this snapshot.
type InventoryPage struct {
 Kind string `json:"kind"`; Revision string `json:"revision,omitempty"`; Snapshot string `json:"snapshot,omitempty"`
 Objects []InventoryObject `json:"objects"`; Next *string `json:"next"`
}
type InventorySnapshot struct {
 mu sync.Mutex
 revision, id string
 rows []InventoryObject
 allow func()bool
 closed bool
}
func newInventorySnapshot(ctx context.Context, revision string, read func(context.Context,string)([]byte,error), allow func()bool)(*InventorySnapshot,error){
 if !catalogID(revision)||read==nil||allow==nil||!allow(){return nil,errInventory};if err:=ctx.Err();err!=nil{return nil,err}
 data,err:=read(ctx,revision);if err!=nil{return nil,err};defer clear(data)
 rows,err:=projectInventory(data);if err!=nil{return nil,err};if err=ctx.Err();err!=nil{return nil,err};if !allow(){return nil,errInventory}
 var b [16]byte;if _,err=rand.Read(b[:]);err!=nil{return nil,err};return &InventorySnapshot{revision:revision,id:hex.EncodeToString(b[:]),rows:rows,allow:allow},nil
}
func (s *InventorySnapshot) Close(){s.mu.Lock();defer s.mu.Unlock();s.closed=true;s.rows=nil;s.allow=nil}
func (s *InventorySnapshot) Page(ctx context.Context,revision string,cursor *string,limit int)(InventoryPage,error){
 s.mu.Lock();defer s.mu.Unlock()
 if s.closed||s.allow==nil||!s.allow(){s.closed=true;s.rows=nil;s.allow=nil;return InventoryPage{Kind:"denied"},nil}
 if revision!=s.revision{return InventoryPage{Kind:"stale"},nil};if err:=ctx.Err();err!=nil{return InventoryPage{},err};if limit<1||limit>50{return InventoryPage{},errInventory}
 offset:=0;if cursor!=nil{prefix:=s.id+"_";if !strings.HasPrefix(*cursor,prefix)||len(*cursor)>64{return InventoryPage{Kind:"stale"},nil};n,err:=strconv.Atoi(strings.TrimPrefix(*cursor,prefix));if err!=nil||n<=0||n>=len(s.rows)||*cursor!=prefix+strconv.Itoa(n){return InventoryPage{},errInventory};offset=n}
 end:=offset+limit;if end>len(s.rows){end=len(s.rows)};rows:=make([]InventoryObject,end-offset)
 for i,o:=range s.rows[offset:end]{o.Refs=append([]string{},o.Refs...);rows[i]=o}
 if !s.allow(){s.closed=true;s.rows=nil;s.allow=nil;return InventoryPage{Kind:"denied"},nil};if err:=ctx.Err();err!=nil{return InventoryPage{},err}
 p:=InventoryPage{Kind:"page",Revision:s.revision,Snapshot:s.id,Objects:rows};if end<len(s.rows){next:=s.id+"_"+strconv.Itoa(end);p.Next=&next};return p,nil
}
