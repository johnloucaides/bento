//go:build linux

package opentdfbridge

import (
 "bytes"
 "context"
 "errors"
 "os"
 "os/exec"
 "path/filepath"
 "strings"
 "syscall"
 "time"
 "unicode/utf8"
)

// Host-only picker for an installed Zenity executable. It runs OUTSIDE the
// renderer compartment on the trusted desktop. No renderer args, environment
// or selected path. The caller must verify the package and trusted session.
// Exit 1 can mean cancellation or failure; treat either as no selection.
var errPicker=errors.New("native picker unavailable")
type pickerOutput struct{buffer bytes.Buffer}
func(w *pickerOutput)Write(b []byte)(int,error){if len(b)>4096-w.buffer.Len(){return 0,errPicker};return w.buffer.Write(b)}
func pickerEnvironment(env []string)([]string,error){
 allowed:=map[string]bool{"DISPLAY":true,"WAYLAND_DISPLAY":true,"XDG_RUNTIME_DIR":true,"DBUS_SESSION_BUS_ADDRESS":true,"LANG":true,"LC_ALL":true,"HOME":true,"XAUTHORITY":true};seen:=map[string]bool{};out:=[]string{}
 for _,v:=range env{k,value,ok:=strings.Cut(v,"=");if !ok||!allowed[k]||seen[k]||len(value)>4096||strings.ContainsAny(value,"\x00\n\r"){return nil,errPicker};seen[k]=true;out=append(out,v)};return out,nil
}
func selectedPath(raw []byte)(string,error){
 if len(raw)<2||len(raw)>4096||raw[len(raw)-1]!='\n'||!utf8.Valid(raw){return "",errPicker};p:=string(raw[:len(raw)-1]);if !filepath.IsAbs(p)||filepath.Clean(p)!=p||strings.ContainsAny(p,"\x00\n\r"){return "",errPicker};return p,nil
}
func openSelection(raw []byte)(*os.File,error){
 p,e:=selectedPath(raw);if e!=nil{return nil,e};f,e:=os.OpenFile(p,os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK|syscall.O_CLOEXEC,0);if e!=nil{return nil,errPicker};info,e:=f.Stat();if e!=nil||!info.Mode().IsRegular()||info.Size()<1||info.Size()>revisionLimit{_ = f.Close();return nil,errPicker};return f,nil
}
func runNativePicker(ctx context.Context,exe string,env []string,admitted func()bool)(*os.File,error){
 if admitted==nil||!admitted()||ctx.Err()!=nil||os.Geteuid()==0||!trustedStoreDir(storeMember(exe))||!trustedExecutable(exe,map[string]bool{storeMember(exe):true}){return nil,errPermission}
 if _,ok:=ctx.Deadline();!ok{return nil,errPicker}
 // Environment is provided exclusively by the trusted desktop supervisor;
 // never inherit the renderer environment or pass broker credentials.
 cmd:=exec.CommandContext(ctx,exe,"--file-selection","--title=Import Bento document JSON","--file-filter=Bento JSON | *.json")
 clean,e:=pickerEnvironment(env);if e!=nil{return nil,e};cmd.Env=clean;cmd.Dir="/";cmd.WaitDelay=2*time.Second;out:=&pickerOutput{};cmd.Stdout=out;defer func(){clear(out.buffer.Bytes())}()
 if e:=cmd.Run();e!=nil{if ctx.Err()!=nil{return nil,ctx.Err()};var exit *exec.ExitError;if errors.As(e,&exit)&&exit.ExitCode()==1{return nil,errActionCancelled};return nil,errPicker}
 if !admitted()||ctx.Err()!=nil{return nil,errPermission};return openSelection(out.buffer.Bytes())
}
