//go:build linux

package opentdfbridge

import (
 "context"
 "errors"
 "io"
 "os"
 "os/exec"
 "path/filepath"
 "regexp"
 "strings"
 "syscall"
)

// Host-only installed manifest. This is a headless pipe peer profile, not
// a graphical browser launcher. Never accept these fields from a renderer.
type RendererManifest struct {
 Bubblewrap, Executable string
 Closure []string
}
var errRenderer = errors.New("renderer launch refused")
var storeRoot = regexp.MustCompile(`^/nix/store/[0123456789abcdfghijklmnpqrsvwxyz]{32}-[A-Za-z0-9+._?=-]+$`)
func storeMember(path string)string{
 if !filepath.IsAbs(path)||filepath.Clean(path)!=path||!strings.HasPrefix(path,"/nix/store/"){return ""}
 parts:=strings.Split(strings.TrimPrefix(path,"/nix/store/"),"/");if len(parts)<2{return ""};root:="/nix/store/"+parts[0];if !storeRoot.MatchString(root){return ""};return root
}
func rendererArgs(m RendererManifest)([]string,error){
 if storeMember(m.Bubblewrap)==""||storeMember(m.Executable)==""||len(m.Closure)==0||len(m.Closure)>4096{return nil,errRenderer}
 seen:=map[string]bool{}
 args:=[]string{"--unshare-user","--unshare-pid","--unshare-net","--unshare-ipc","--unshare-uts","--unshare-cgroup","--disable-userns","--die-with-parent","--new-session","--cap-drop","ALL","--clearenv","--dir","/nix","--dir","/nix/store"}
 for _,p:=range m.Closure{if !storeRoot.MatchString(p)||seen[p]{return nil,errRenderer};seen[p]=true;args=append(args,"--ro-bind",p,p)}
 if !seen[storeMember(m.Executable)]{return nil,errRenderer}
 return append(args,"--proc","/proc","--dev","/dev","--size","67108864","--tmpfs","/tmp","--dir","/tmp/home","--setenv","HOME","/tmp/home","--setenv","TMPDIR","/tmp","--setenv","LANG","C.UTF-8","--chdir","/tmp","--",m.Executable),nil
}
func rootOwned(info os.FileInfo)bool{st,ok:=info.Sys().(*syscall.Stat_t);return ok&&st.Uid==0&&info.Mode().Perm()&0022==0}
func trustedStoreDir(path string)bool{info,e:=os.Lstat(path);return e==nil&&info.IsDir()&&rootOwned(info)}
func trustedExecutable(path string,allowed map[string]bool)bool{
 resolved,e:=filepath.EvalSymlinks(path);if e!=nil||!allowed[storeMember(resolved)]{return false};info,e:=os.Stat(resolved);return e==nil&&info.Mode().IsRegular()&&rootOwned(info)&&info.Mode().Perm()&0111!=0&&info.Mode()&(os.ModeSetuid|os.ModeSetgid)==0
}
// Runs a trusted installed peer with stdin/stdout connected to a host-owned
// duplex stream. No shell, arguments from the peer, inherited environment,
// ExtraFiles, fallback, or diagnostic output. Package signature/closure
// attestation and cgroup quotas are separate mandatory host admission gates.
func runRenderer(ctx context.Context,m RendererManifest,peer io.ReadWriteCloser,admitted func()bool)error{
 if peer==nil{return errRenderer};defer peer.Close()
 if os.Geteuid()==0||admitted==nil||!admitted()||ctx.Err()!=nil{return errRenderer}
 args,e:=rendererArgs(m);if e!=nil{return e}
 if !trustedStoreDir("/nix")||!trustedStoreDir("/nix/store")||!trustedStoreDir(storeMember(m.Bubblewrap)){return errRenderer}
 allowed:=map[string]bool{};for _,p:=range m.Closure{if !trustedStoreDir(p){return errRenderer};allowed[p]=true}
 if !trustedExecutable(m.Executable,allowed)||!trustedExecutable(m.Bubblewrap,map[string]bool{storeMember(m.Bubblewrap):true})||!admitted(){return errRenderer}
 cmd:=exec.CommandContext(ctx,m.Bubblewrap,args...);cmd.Env=[]string{};cmd.Dir="/";cmd.Stdin=peer;cmd.Stdout=peer;cmd.Stderr=io.Discard
 // Close the peer when the process or lifetime ends to unblock Go's pipe
 // copy goroutines. Host must also cancel ctx on authorization revocation.
 done:=make(chan struct{});defer close(done)
 go func(){select{case <-ctx.Done():_ = peer.Close();case <-done:}}()
 // Use explicit os pipes rather than exec's internal stream-copy wait: if
 // the child exits, close the peer before joining the copy goroutines.
 inR,inW,e:=os.Pipe();if e!=nil{return errRenderer};defer inR.Close();defer inW.Close()
 outR,outW,e:=os.Pipe();if e!=nil{return errRenderer};defer outR.Close();defer outW.Close()
 cmd.Stdin=inR;cmd.Stdout=outW
 if e=cmd.Start();e!=nil{return errRenderer};_ = inR.Close();_ = outW.Close()
 copies:=make(chan struct{},2)
 go func(){_,_=io.Copy(inW,peer);_ = inW.Close();copies<-struct{}{}}()
 go func(){_,_=io.Copy(peer,outR);copies<-struct{}{}}()
 e=cmd.Wait();_ = peer.Close();_ = inW.Close();_ = outR.Close();<-copies;<-copies
 if e!=nil||ctx.Err()!=nil||!admitted(){return errRenderer};return nil
}
