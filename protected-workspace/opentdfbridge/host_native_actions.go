//go:build linux

package opentdfbridge

import (
 "context"
 "errors"
 "os"
)

// NativeActionSession is held by the trusted host supervisor only. The
// renderer gets parameterless create/import commands, not this object.
// Keep one per admitted creation session; cancel outstanding contexts
// before Close. Recovery receipts stay host-side.
type NativeActionSession struct { actions *nativeActions }

func(s *CreationSession) OpenNativeActions(pickerExecutable string,desktopEnvironment []string,confirmBlank func(context.Context)(bool,error))(*NativeActionSession,error){
 if s==nil||!s.service.valid()||confirmBlank==nil||storeMember(pickerExecutable)==""{return nil,errPermission}
 env,e:=pickerEnvironment(desktopEnvironment);if e!=nil{return nil,e}
 a:=&nativeActions{service:s.service,consent:confirmBlank}
 a.picker=func(ctx context.Context)(*os.File,error){return runNativePicker(ctx,pickerExecutable,env,s.service.valid)}
 return &NativeActionSession{actions:a},nil
}
func actionStatus(e error)string{
 if e==nil{return "published"}
 if errors.Is(e,errActionCancelled){return "cancelled"}
 if errors.Is(e,errPermission){return "denied"}
 return "unavailable"
}
func(s *NativeActionSession) CreateBlank(ctx context.Context)string{
 if s==nil||s.actions==nil{return "denied"};if _,ok:=ctx.Deadline();!ok{return "unavailable"};_,e:=s.actions.start(ctx,"blank");return actionStatus(e)
}
func(s *NativeActionSession) ImportJSON(ctx context.Context)string{
 if s==nil||s.actions==nil{return "denied"};if _,ok:=ctx.Deadline();!ok{return "unavailable"};_,e:=s.actions.start(ctx,"import");return actionStatus(e)
}
// Retry and Close are supervisor actions, never renderer-callable RPCs.
func(s *NativeActionSession) Retry(ctx context.Context)(CreationReceipt,error){
 if s==nil||s.actions==nil{return CreationReceipt{},errPermission};if _,ok:=ctx.Deadline();!ok{return CreationReceipt{},errActionPending};return s.actions.retry(ctx)
}
func(s *NativeActionSession) Close()string{if s==nil||s.actions==nil{return ""};return s.actions.close()}

 // The separate trusted consent callback must explicitly name a text document.
 func(s *CreationSession) OpenNativeActionsWithDocuments(pickerExecutable string,desktopEnvironment []string,confirmBlank,confirmDocument func(context.Context)(bool,error))(*NativeActionSession,error){
  if confirmDocument==nil{return nil,errPermission}
  actions,e:=s.OpenNativeActions(pickerExecutable,desktopEnvironment,confirmBlank);if e!=nil{return nil,e};actions.actions.consentDocument=confirmDocument;return actions,nil
 }
 func(s *NativeActionSession) CreateDocument(ctx context.Context)string{
  if s==nil||s.actions==nil{return "denied"};if _,ok:=ctx.Deadline();!ok{return "unavailable"};_,e:=s.actions.start(ctx,"blank-type");return actionStatus(e)
 }
