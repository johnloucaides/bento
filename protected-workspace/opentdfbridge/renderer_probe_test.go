//go:build linux

package opentdfbridge

import (
 "bufio"
 "context"
 "encoding/json"
 "io"
 "net"
 "os"
 "os/exec"
 "testing"
 "time"
)

type probeChallenge struct { Namespaces map[string]string; Sentinel string; Port int; Closure []string }
type probeReport struct { Checks map[string]bool `json:"checks"` }
var probeChecks=[]string{"ns_user","ns_pid","ns_mnt","ns_net","ns_ipc","ns_uts","ns_cgroup","nonroot","sentinel_hidden","host_paths_hidden","environment","capabilities","no_new_privileges","closure_only","closure_readonly","bounded_tmpfs","loopback_only","host_loopback_denied","nested_userns_denied","no_unexpected_fds"}
func makeChallenge(t *testing.T,closure []string)probeChallenge{
 t.Helper();c:=probeChallenge{Namespaces:map[string]string{},Closure:closure}
 for _,name:=range []string{"user","pid","mnt","net","ipc","uts","cgroup"}{v,e:=os.Readlink("/proc/self/ns/"+name);if e!=nil{t.Fatal(e)};c.Namespaces[name]=v}
 f,e:=os.CreateTemp("/tmp","bento-host-sentinel-");if e!=nil{t.Fatal(e)};c.Sentinel=f.Name();if _,e=f.WriteString("SYNTHETIC SENTINEL");e!=nil{t.Fatal(e)};if e=f.Close();e!=nil{t.Fatal(e)};t.Cleanup(func(){_ = os.Remove(c.Sentinel)})
 l,e:=net.Listen("tcp4","127.0.0.1:0");if e!=nil{t.Fatal(e)};t.Cleanup(func(){_ = l.Close()});c.Port=l.Addr().(*net.TCPAddr).Port
 return c
}
func readProbe(t *testing.T,r io.Reader)probeReport{
 t.Helper();line,e:=bufio.NewReaderSize(r,4096).ReadSlice('\n');if e!=nil{t.Fatal(e)};var p probeReport;if json.Unmarshal(line,&p)!=nil||len(p.Checks)!=len(probeChecks){t.Fatal("invalid probe report")};for _,k:=range probeChecks{if _,ok:=p.Checks[k];!ok{t.Fatal("missing probe check",k)}};return p
}
func TestProbeUnsandboxedNegative(t *testing.T){
 path:=os.Getenv("BENTO_UNSANDBOXED_PROBE");if path==""{t.Skip("local negative fixture not configured")};ctx,cancel:=context.WithTimeout(context.Background(),10*time.Second);defer cancel();cmd:=exec.CommandContext(ctx,path);in,e:=cmd.StdinPipe();if e!=nil{t.Fatal(e)};out,e:=cmd.StdoutPipe();if e!=nil{t.Fatal(e)};if e=cmd.Start();e!=nil{t.Fatal(e)};defer func(){_ = cmd.Process.Kill();_ = cmd.Wait()}()
 c:=makeChallenge(t,nil);if e=json.NewEncoder(in).Encode(c);e!=nil{t.Fatal(e)};p:=readProbe(t,out);for _,k:=range []string{"ns_user","ns_mnt","ns_net","sentinel_hidden","host_loopback_denied"}{if p.Checks[k]{t.Fatal("unsandboxed process passed",k)}};if _,e=in.Write([]byte{'A'});e!=nil{t.Fatal(e)};_ = in.Close();if e=cmd.Wait();e==nil{t.Fatal("unsandboxed probe returned success")}
}
// Opt-in actual namespace qualification. Never run this as root and never
// convert a skipped/missing manifest into a positive qualification result.
func TestRendererLiveIsolation(t *testing.T){
 path:=os.Getenv("BENTO_ISOLATION_MANIFEST");if path==""{t.Skip("installed qualification manifest not configured")};if os.Geteuid()==0{t.Fatal("qualification must run as an unprivileged user")};b,e:=os.ReadFile(path);if e!=nil||len(b)>1<<20{t.Fatal("manifest unavailable")};var m RendererManifest;if json.Unmarshal(b,&m)!=nil{t.Fatal("invalid installed manifest")};if _,e=rendererArgs(m);e!=nil{t.Fatal(e)}
 for _,hold:=range []bool{false,true}{name:="normal";if hold{name="cancel"};t.Run(name,func(t *testing.T){ctx,cancel:=context.WithTimeout(context.Background(),15*time.Second);defer cancel();c:=makeChallenge(t,m.Closure);a,z:=net.Pipe();defer a.Close();_ = a.SetDeadline(time.Now().Add(12*time.Second));done:=make(chan error,1);go func(){done<-runRenderer(ctx,m,z,func()bool{return true})}();if e=json.NewEncoder(a).Encode(c);e!=nil{t.Fatal(e)};p:=readProbe(t,a);for _,k:=range probeChecks{if !p.Checks[k]{t.Errorf("isolation check failed: %s",k)}};if hold{if _,e=a.Write([]byte{'H'});e!=nil{t.Fatal(e)};cancel()}else{if _,e=a.Write([]byte{'A'});e!=nil{t.Fatal(e)}};select{case e:=<-done:if (!hold&&e!=nil)||(hold&&e==nil){t.Fatal("unexpected launcher exit",e)};case <-time.After(5*time.Second):t.Fatal("launcher teardown timed out")};if _,e=a.Read(make([]byte,1));e==nil{t.Fatal("peer not closed")}})}
}
