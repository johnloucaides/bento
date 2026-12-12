//go:build linux

// Synthetic qualification peer, not a browser or production application.
package main

import (
 "bufio"
 "encoding/json"
 "errors"
 "fmt"
 "io"
 "net"
 "os"
 "os/exec"
 "path/filepath"
 "strconv"
 "strings"
 "syscall"
 "time"
)

type challenge struct { Namespaces map[string]string; Sentinel string; Port int; Closure []string }
type report struct { Checks map[string]bool `json:"checks"` }
var namespaces=[]string{"user","pid","mnt","net","ipc","uts","cgroup"}
func absent(p string)bool{_,e:=os.Lstat(p);return errors.Is(e,os.ErrNotExist)}
func probe(c challenge)report{
 r:=report{Checks:map[string]bool{}};m:=r.Checks
 for _,name:=range namespaces{v,e:=os.Readlink("/proc/self/ns/"+name);m["ns_"+name]=e==nil&&c.Namespaces[name]!=""&&v!=c.Namespaces[name]}
 m["nonroot"]=os.Geteuid()!=0
 m["sentinel_hidden"]=filepath.Dir(c.Sentinel)=="/tmp"&&strings.HasPrefix(filepath.Base(c.Sentinel),"bento-host-sentinel-")&&absent(c.Sentinel)
 m["host_paths_hidden"]=absent("/home")&&absent("/root")&&absent("/run/user")&&absent("/sys")&&absent("/etc")
 env:=map[string]string{"HOME":"/tmp/home","TMPDIR":"/tmp","LANG":"C.UTF-8"};m["environment"]=len(os.Environ())==len(env);for k,v:=range env{m["environment"]=m["environment"]&&os.Getenv(k)==v}
 status,e:=os.ReadFile("/proc/self/status");fields:=map[string]string{};if e==nil{for _,line:=range strings.Split(string(status),"\n"){k,v,ok:=strings.Cut(line,":");if ok{fields[k]=strings.TrimSpace(v)}}}
 m["capabilities"]=fields["CapEff"]=="0000000000000000"&&fields["CapPrm"]=="0000000000000000"&&fields["CapAmb"]=="0000000000000000"&&fields["CapBnd"]=="0000000000000000"
 m["no_new_privileges"]=fields["NoNewPrivs"]=="1"
 entries,e:=os.ReadDir("/nix/store");want:=map[string]bool{};m["closure_only"]=e==nil&&len(c.Closure)>0&&len(entries)==len(c.Closure);m["closure_readonly"]=len(c.Closure)>0
 for _,p:=range c.Closure{base:=filepath.Base(p);if filepath.Dir(p)!="/nix/store"||want[base]{m["closure_only"]=false;continue};want[base]=true;var fs syscall.Statfs_t;if syscall.Statfs(p,&fs)!=nil||fs.Flags&1==0{m["closure_readonly"]=false}}
 for _,entry:=range entries{if !want[entry.Name()]{m["closure_only"]=false}}
 var tmp syscall.Statfs_t;m["bounded_tmpfs"]=syscall.Statfs("/tmp",&tmp)==nil&&tmp.Type==0x01021994&&uint64(tmp.Blocks)*uint64(tmp.Bsize)<=64*1024*1024
 interfaces,e:=net.Interfaces();m["loopback_only"]=e==nil&&len(interfaces)==1&&interfaces[0].Name=="lo"
 m["host_loopback_denied"]=false;if c.Port>0&&c.Port<=65535{conn,e:=net.DialTimeout("tcp4","127.0.0.1:"+strconv.Itoa(c.Port),time.Second);if conn!=nil{conn.Close()};m["host_loopback_denied"]=e!=nil}
 m["nested_userns_denied"]=false
 if m["ns_user"]&&m["nonroot"]{exe,e:=os.Executable();if e==nil{cmd:=exec.Command(exe,"nested-check");cmd.SysProcAttr=&syscall.SysProcAttr{Cloneflags:syscall.CLONE_NEWUSER};err:=cmd.Run();m["nested_userns_denied"]=errors.Is(err,syscall.EPERM)||errors.Is(err,syscall.ENOSPC)}}
 fds,e:=os.ReadDir("/proc/self/fd");m["no_unexpected_fds"]=e==nil
 for _,f:=range fds{n,e:=strconv.Atoi(f.Name());if e!=nil{m["no_unexpected_fds"]=false;continue};if n<3{continue};target,e:=os.Readlink("/proc/self/fd/"+f.Name());if errors.Is(e,os.ErrNotExist){continue};if e!=nil||(target!="anon_inode:[eventpoll]"&&target!="anon_inode:[eventfd]"){m["no_unexpected_fds"]=false}}
 return r
}
func main(){
 if len(os.Args)==2&&os.Args[1]=="nested-check"{return}
 if len(os.Args)!=1{os.Exit(2)}
 in:=bufio.NewReaderSize(os.Stdin,64*1024);line,e:=in.ReadSlice('\n');if e!=nil{os.Exit(2)};var c challenge;if json.Unmarshal(line,&c)!=nil{os.Exit(2)}
 r:=probe(c);if json.NewEncoder(os.Stdout).Encode(r)!=nil{os.Exit(2)}
 // Keep stdout alive until the supervisor acknowledges the report.
 // A hold acknowledgement exercises cancellation of an active peer.
 ack,e:=in.ReadByte();if e!=nil{os.Exit(2)};if ack=='H'{_,_=io.Copy(io.Discard,in);return};if ack!='A'{os.Exit(2)}
 for _,ok:=range r.Checks{if !ok{fmt.Fprintln(os.Stderr,"isolation probe failed");os.Exit(1)}}
}
