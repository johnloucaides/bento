//go:build linux

package opentdfbridge

import (
 "context"
 "io"
 "net"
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

// RunHeadlessEditor is the initial native peer launch integration, NOT the
// graphical application. The host must verify the installed closure and
// establish external quotas before admission, and cancel ctx on revocation.
// Never pass a manifest obtained from the workspace or renderer.
func(s *PublishedSession) RunHeadlessEditor(ctx context.Context,m RendererManifest,request PublishedLaunch,admitted func()bool)error{
 if s==nil||admitted==nil||!admitted(){return errPermission}
 if _,ok:=ctx.Deadline();!ok{return errRenderer}
 _,bound,e:=s.host.selectWorkspace(ctx,request.Workspace,request.Revision,request.Mode);if e!=nil||bound!=request{return errPermission}
 ctx,cancel:=context.WithCancel(ctx);defer cancel()
 host,child:=net.Pipe();defer host.Close();defer child.Close()
 done:=make(chan error,1)
 go func(){done<-s.host.editor(ctx,bound.Workspace,bound.Revision,bound.Mode,host);_ = host.Close()}()
 e=runRenderer(ctx,m,child,func()bool{action:="read";if bound.Mode=="edit"{action="write"};return admitted()&&s.host.allowed(bound.Workspace,action)})
 _ = child.Close();cancel();serveErr:=<-done
 if e!=nil{return e};return serveErr
}

func(s *PublishedSession) CreateComment(ctx context.Context,workspace string,q CommentRequest)(CommentReceipt,error){
 if s==nil{return CommentReceipt{},errPermission}
 return s.host.createComment(ctx,workspace,q)
}

// Trusted host only: never pass this session or workspace selector into a renderer.
func(s *PublishedSession) ReviewSnapshot(ctx context.Context,workspace,revision string)(ReviewSnapshot,error){
 if s==nil{return ReviewSnapshot{},errPermission}
 return s.host.reviewSnapshot(ctx,workspace,revision)
}
func(s *PublishedSession) ActOnReview(ctx context.Context,workspace string,q ReviewActionRequest)(CommentReceipt,error){
 if s==nil{return CommentReceipt{},errPermission}
 return s.host.actOnReview(ctx,workspace,q)
}

 // Trusted supervisor only. Accepting a proposal changes document bytes;
 // graphical clients must reload the acknowledged revision, not just its ID.
func(s *PublishedSession) ActOnChange(ctx context.Context,workspace string,q ChangeRequest)(CommentReceipt,error){
 if s==nil{return CommentReceipt{},errPermission}
 return s.host.actOnChange(ctx,workspace,q)
}
