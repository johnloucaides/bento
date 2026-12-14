//go:build linux

package opentdfbridge

import (
 "context"
 "net"
)

// Trusted supervisor constructs one bridge per authenticated renderer peer.
// The webview integration must verify the exact installed main-frame origin,
// provide a bounded lifetime, and destroy the peer on bridge.Done(). Deliver
// the final close receipt before normal teardown; revoke immediately on loss
// of admission. No renderer-supplied role, workspace or native function.
func openPublishedGraphicalBridge(ctx context.Context,role string,admitted func()bool,action func(context.Context,string)string,serve func(context.Context,net.Conn)error)(*GraphicalBridge,error){
 a,z:=net.Pipe();b,e:=newGraphicalBridge(ctx,a,role,admitted,action);if e!=nil{_ = z.Close();return nil,e}
 go func(){defer z.Close();_ = serve(b.ctx,z)}()
 return b,nil
}
func(s *PublishedSession) OpenCatalogBridge(ctx context.Context,actions *NativeActionSession,admitted func()bool)(*GraphicalBridge,error){
 if s==nil||admitted==nil||!s.host.registry.valid(){return nil,errPermission}
 var action func(context.Context,string)string
 if actions!=nil{
  if actions.actions==nil{return nil,errPermission}
  source:=actions.actions.service;current:=s.host.registry
  a,ok:=source.cipher.(*Adapter);b,ok2:=current.cipher.(*Adapter)
  if !ok||!ok2||a!=b||source.subject!=current.subject||source.root!=current.root||source.registry!=current.registry{return nil,errPermission}
  action=func(ctx context.Context,method string)string{if method=="native.create"{return actions.CreateBlank(ctx)};if method=="native.create-document"{return actions.CreateDocument(ctx)};if method=="native.import"{return actions.ImportJSON(ctx)};return "denied"}
 }
 return openPublishedGraphicalBridge(ctx,"catalog",func()bool{return admitted()&&s.host.registry.valid()},action,func(ctx context.Context,c net.Conn)error{return s.ServeCatalog(ctx,c)})
}
func(s *PublishedSession) OpenEditorBridge(ctx context.Context,request PublishedLaunch,admitted func()bool)(*GraphicalBridge,error){
 if s==nil||admitted==nil||!admitted(){return nil,errPermission}
 _,bound,e:=s.host.selectWorkspace(ctx,request.Workspace,request.Revision,request.Mode);if e!=nil||bound!=request{return nil,errPermission}
 action:="read";if bound.Mode=="edit"{action="write"}
 return openPublishedGraphicalBridge(ctx,"editor",func()bool{return admitted()&&s.host.allowed(bound.Workspace,action)},nil,func(ctx context.Context,c net.Conn)error{return s.ServeEditor(ctx,c,bound.Workspace,bound.Revision,bound.Mode)})
}
func(s *PublishedSession) OpenInspectorBridge(ctx context.Context,workspace,revision string,admitted func()bool)(*GraphicalBridge,error){
 if s==nil||admitted==nil||!admitted()||!s.host.allowed(workspace,"inspect"){return nil,errPermission}
 return openPublishedGraphicalBridge(ctx,"inspector",func()bool{return admitted()&&s.host.allowed(workspace,"inspect")},nil,func(ctx context.Context,c net.Conn)error{return s.ServeInspector(ctx,c,workspace,revision)})
}
