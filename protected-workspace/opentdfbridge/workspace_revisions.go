//go:build linux

package opentdfbridge

import "context"

// WorkspaceRevisions is host-side only. Never expose the store or its root
// directory to Bento's renderer. The broker supplies the root, a trusted
// workspace ID, and authoritative read/write authorization.
type WorkspaceRevisions struct { store *revisionStore }

// OpenWorkspaceRevisions uses only the admitted SDK adapter; the internal
// test cipher cannot be selected through this public API.
func (a *Adapter) OpenWorkspaceRevisions(root, workspace string, authorize func(subject, workspace string, write bool) bool) (*WorkspaceRevisions,error) {
 if a==nil||a.client==nil||a.subject==""||a.active==nil||authorize==nil{return nil,errPermission}
 allow:=func(write bool)bool{return a.active()&&authorize(a.subject,workspace,false)&&(!write||authorize(a.subject,workspace,true))}
 if !allow(false){return nil,errPermission}
 s,err:=openRevisionPersistence(root,workspace,a.subject,a,allow)
 if err!=nil{return nil,err};return &WorkspaceRevisions{s},nil
}
func (w *WorkspaceRevisions) Head(ctx context.Context)(string,error){return w.store.head(ctx)}
func (w *WorkspaceRevisions) Read(ctx context.Context,revision string)([]byte,error){return w.store.read(ctx,revision)}
func (w *WorkspaceRevisions) Commit(ctx context.Context,base,operation string,data []byte)(string,error){return w.store.commit(ctx,base,operation,data)}
