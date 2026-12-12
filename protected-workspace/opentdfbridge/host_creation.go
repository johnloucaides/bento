//go:build linux

package opentdfbridge

import ("context";"os")

// CreationSession belongs to the trusted native host, not a renderer.
// A reservation is bound to the admitted subject and the create permission;
// the host must separately provision/check policy for subsequent editor reads
// and writes. Only the real admitted Adapter is accepted here.
type CreationSession struct { service creationService }

func (a *Adapter) OpenCreation(root,registry string,authorizeCreate func(subject string)bool)(*CreationSession,error){
 if a==nil||a.client==nil||a.subject==""||a.active==nil||authorizeCreate==nil{return nil,errPermission}
 active:=func()bool{return a.active()&&authorizeCreate(a.subject)}
 s:=creationService{root:root,registry:registry,subject:a.subject,cipher:a,active:active}
 if !s.valid(){return nil,errPermission}
 return &CreationSession{service:s},nil
}
func (s *CreationSession) Reserve(ctx context.Context,kind string)(string,error){
 if s==nil{return "",errPermission};return s.service.reserve(ctx,kind)
}
// raw must come from a user-authorized host import action, not a path from
// the renderer. Blank reservations require nil/empty input.
func (s *CreationSession) Complete(ctx context.Context,operation string,raw []byte)(CreationReceipt,error){
 if s==nil{return CreationReceipt{},errPermission};return s.service.complete(ctx,operation,raw)
}
// Published returns initial-revision receipts, not current revision heads.
// This is owner-only administrative metadata, NOT general workspace ACLs.
func (s *CreationSession) Published(ctx context.Context)([]CreationReceipt,error){
 if s==nil{return nil,errPermission};return s.service.published(ctx)
}

// CompleteSelected imports a descriptor opened by the trusted native picker.
// The host owns the descriptor and user consent; no renderer pathname.
func (s *CreationSession) CompleteSelected(ctx context.Context,operation string,source *os.File)(CreationReceipt,error){
 if s==nil{return CreationReceipt{},errPermission};return s.service.completeSelected(ctx,operation,source)
}
