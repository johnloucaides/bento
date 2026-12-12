//go:build linux

package opentdfbridge

import (
 "context"
 "io"
 "os"
 "syscall"
)

// File was explicitly selected and opened by the trusted native host.
// No path from a renderer. The host retains ownership of the descriptor.
// ReadAt preserves its offset. A regular file may still be changed by a
// concurrent writer; metadata comparison detects ordinary changes, not a
// cryptographically authenticated snapshot of a hostile filesystem.
func (s creationService) completeSelected(ctx context.Context,op string,f *os.File)(CreationReceipt,error){
 var empty CreationReceipt
 if !s.valid(){return empty,errPermission};if e:=ctx.Err();e!=nil{return empty,e}
 r,e:=s.record(op);if e!=nil||r.Subject!=s.subject{return empty,errPermission};if r.Kind!="import"||f==nil{return empty,errCreation}
 before,e:=f.Stat();if e!=nil||!before.Mode().IsRegular()||before.Size()<1||before.Size()>revisionLimit{return empty,errCreation}
 b:=make([]byte,int(before.Size()));defer clear(b)
 for off:=0;off<len(b);{if e=ctx.Err();e!=nil{return empty,e};if !s.valid(){return empty,errPermission};end:=off+streamChunk;if end>len(b){end=len(b)};n,e:=f.ReadAt(b[off:end],int64(off));if e!=nil||n!=end-off{return empty,errCreation};off=end}
 var extra [1]byte;if n,e:=f.ReadAt(extra[:],before.Size());n!=0||e!=io.EOF{return empty,errCreation}
 after,e:=f.Stat();if e!=nil||!os.SameFile(before,after)||before.Size()!=after.Size()||!before.ModTime().Equal(after.ModTime()){return empty,errCreation}
 a,ok:=before.Sys().(*syscall.Stat_t);z,ok2:=after.Sys().(*syscall.Stat_t);if !ok||!ok2||a.Ctim!=z.Ctim{return empty,errCreation}
 if !s.valid(){return empty,errPermission};return s.complete(ctx,op,b)
}
