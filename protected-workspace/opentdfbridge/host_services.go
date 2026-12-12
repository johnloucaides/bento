//go:build linux

package opentdfbridge

import (
 "context"
 "os"
 "path/filepath"
)

// CatalogSession is for the trusted host, not a direct renderer endpoint.
// The host owns the registry and the compartment launcher; this does not
// implement IPC or establish a process security boundary.
type CatalogSession struct { catalog hostCatalog }

func (a *Adapter) OpenCatalog(root string, registry func(context.Context)([]CatalogRecord,error), authorize func(subject,workspace string,write bool)bool, launch func(context.Context,string,string,string)error)(*CatalogSession,error){
 if a==nil||a.client==nil||a.subject==""||a.active==nil||!a.active()||!filepath.IsAbs(root)||registry==nil||authorize==nil||launch==nil{return nil,errPermission}
 allow:=func(id string,write bool)bool{return a.active()&&authorize(a.subject,id,false)&&(!write||authorize(a.subject,id,true))}
 head:=func(ctx context.Context,id string)(string,error){
  if !catalogID(id)||!allow(id,false){return "",errPermission}
  info,e:=os.Lstat(filepath.Join(root,id));if e!=nil{return "",errCatalog};if !info.IsDir()||info.Mode().Perm()!=0700{return "",errCatalog}
  store,e:=a.OpenWorkspaceRevisions(root,id,authorize);if e!=nil{return "",e};return store.Head(ctx)
 }
 return &CatalogSession{hostCatalog{registry:registry,allow:allow,head:head,launch:launch}},nil
}
func (s *CatalogSession) List(ctx context.Context,query string,cursor *string,limit int)(CatalogPage,error){return s.catalog.list(ctx,query,cursor,limit)}
func (s *CatalogSession) Launch(ctx context.Context,id,revision,mode string)(string,error){return s.catalog.open(ctx,id,revision,mode)}

// Separate diagnostics permission is mandatory, in addition to workspace
// read permission. The caller owns snapshot lifetime and must scope the
// handle to one host session. Whole-workspace policy only; not appropriate
// for independently entitled objects.
func (w *WorkspaceRevisions) OpenInventory(ctx context.Context,revision string,inspect func(subject,workspace string)bool)(*InventorySnapshot,error){
 if w==nil||w.store==nil||inspect==nil{return nil,errPermission}
 allow:=func()bool{return w.store.allow(false)&&inspect(w.store.subject,w.store.workspace)}
 return newInventorySnapshot(ctx,revision,w.Read,allow)
}
