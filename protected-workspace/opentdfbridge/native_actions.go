//go:build linux

package opentdfbridge

import (
 "context"
 "errors"
 "os"
 "sync"
)

// NativeActions is trusted host-side state, not a renderer API. One instance
// per admitted session. Its callbacks MUST present trusted native consent.
// A pending operation is deliberately retained on an uncertain completion.
type nativeActions struct {
 mu sync.Mutex
 service creationService
 consent func(context.Context) (bool,error)
 consentDocument func(context.Context) (bool,error)
 picker func(context.Context) (*os.File,error)
 pending string
 source *os.File
 closed bool
}
var errActionPending=errors.New("creation requires host reconciliation")
var errActionCancelled=errors.New("native action cancelled")
func (a *nativeActions) start(ctx context.Context,kind string)(CreationReceipt,error){
 a.mu.Lock();defer a.mu.Unlock();var empty CreationReceipt
 if a.closed||!a.service.valid(){return empty,errPermission};if a.pending!=""{return empty,errActionPending};if e:=ctx.Err();e!=nil{return empty,e}
 var f *os.File
 switch kind{
 case "blank":
  if a.consent==nil{return empty,errPermission};yes,e:=a.consent(ctx);if e!=nil{return empty,e};if !yes{return empty,errActionCancelled}
 case "blank-type":
  if a.consentDocument==nil{return empty,errPermission};yes,e:=a.consentDocument(ctx);if e!=nil{return empty,e};if !yes{return empty,errActionCancelled}
 case "import":
  if a.picker==nil{return empty,errPermission};var e error;f,e=a.picker(ctx);if e!=nil{if f!=nil{_ = f.Close()};return empty,e};if f==nil{return empty,errActionCancelled}
 default:return empty,errCreation
 }
 if !a.service.valid()||ctx.Err()!=nil{if f!=nil{_ = f.Close()};return empty,errPermission}
 op,e:=a.service.reserve(ctx,kind);if e!=nil{if f!=nil{_ = f.Close()};return empty,e}
 a.pending,a.source=op,f
 return a.finish(ctx)
}
// Only an explicit trusted host recovery action may retry. The descriptor
// may have changed since the initial attempt: the store compares exact bytes
// for a committed operation and returns conflict rather than replacing it.
func(a *nativeActions) retry(ctx context.Context)(CreationReceipt,error){
 a.mu.Lock();defer a.mu.Unlock();if a.closed||!a.service.valid(){return CreationReceipt{},errPermission};if a.pending==""{return CreationReceipt{},errCreation};return a.finish(ctx)
}
func(a *nativeActions) finish(ctx context.Context)(CreationReceipt,error){
 var r CreationReceipt;var e error
 if a.source==nil{r,e=a.service.complete(ctx,a.pending,nil)}else{r,e=a.service.completeSelected(ctx,a.pending,a.source)}
 if e!=nil{return CreationReceipt{},e}
 a.pending="";if a.source!=nil{_ = a.source.Close();a.source=nil};return r,nil
}
// Returns an unpublished/uncertain operation for trusted host reconciliation.
// Closing never deletes or automatically creates a second workspace.
func(a *nativeActions) close()string{a.mu.Lock();defer a.mu.Unlock();a.closed=true;if a.source!=nil{_ = a.source.Close();a.source=nil};return a.pending}
