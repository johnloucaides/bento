//go:build linux

package opentdfbridge

import (
 "context"
 "io"
)

// The trusted native host supplies a connected, private peer channel with a
// lifetime context and performs compartment admission and teardown. These
// methods do not create listeners or authenticate transport peers.
func (s *CatalogSession) Serve(ctx context.Context, conn io.ReadWriteCloser) error {
 if s==nil { _=conn.Close();return errPermission }
 return serveScoped(ctx,conn,s,nil,nil)
}
func (w *WorkspaceRevisions) ServeEditor(ctx context.Context, conn io.ReadWriteCloser, revision, documentID, mode string) error {
 if w==nil||w.store==nil { _=conn.Close();return errPermission }
 return serveScoped(ctx,conn,nil,&editorChannel{revisions:w,revision:revision,documentID:documentID,mode:mode,allow:w.store.allow},nil)
}
func (s *InventorySnapshot) Serve(ctx context.Context, conn io.ReadWriteCloser) error {
 if s==nil { _=conn.Close();return errPermission }
 return serveScoped(ctx,conn,nil,nil,s)
}
