//go:build linux

package opentdfbridge

import (
 "context"
 "io"
)

// PublishedSession is trusted host-side orchestration. It must not be
// injected into a renderer. The launcher supplies independently confined
// compartments and private authenticated peer connections.
type PublishedSession struct { host publishedHost }

// Create permission is deliberately independent of existing workspace use.
// authorize must explicitly decide metadata/read/write/inspect for each
// workspace and the admitted subject. This preview remains owner-only.
func (a *Adapter) OpenPublishedSession(root, registry string, authorize func(subject,workspace,action string)bool, launch func(context.Context,PublishedLaunch)error)(*PublishedSession,error){
 if a==nil||a.client==nil||a.subject==""||a.active==nil||authorize==nil||launch==nil{return nil,errPermission}
 source:=creationService{root:root,registry:registry,subject:a.subject,cipher:a,active:a.active}
 if !source.valid(){return nil,errPermission}
 h:=publishedHost{registry:source,policy:func(id,action string)bool{return a.active()&&authorize(a.subject,id,action)},launch:launch}
 return &PublishedSession{host:h},nil
}
func(s *PublishedSession) ServeCatalog(ctx context.Context,conn io.ReadWriteCloser)error{
 if s==nil||!s.host.registry.valid(){_ = conn.Close();return errPermission}
 return serveScoped(ctx,conn,s.host,nil,nil)
}
// The host uses the launch receipt to start a new editor compartment. This
// method re-resolves the current published revision and document ID.
func(s *PublishedSession) ServeEditor(ctx context.Context,conn io.ReadWriteCloser,workspace,revision,mode string)error{
 if s==nil{_ = conn.Close();return errPermission}
 return s.host.editor(ctx,workspace,revision,mode,conn)
}
// A separately authorized, revision-scoped diagnostics compartment; never
// share the catalog or editor connection with it.
func(s *PublishedSession) ServeInspector(ctx context.Context,conn io.ReadWriteCloser,workspace,revision string)error{
 if s==nil{_ = conn.Close();return errPermission}
 snapshot,e:=s.host.inventory(ctx,workspace,revision);if e!=nil{_ = conn.Close();return e}
 return serveScoped(ctx,conn,nil,nil,snapshot)
}
