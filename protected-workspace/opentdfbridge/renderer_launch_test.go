//go:build linux

package opentdfbridge

import (
 "context"
 "net"
 "slices"
 "strings"
 "testing"
)
const runtimeRoot="/nix/store/00000000000000000000000000000000-renderer"
const depRoot="/nix/store/11111111111111111111111111111111-runtime"
const bwrapRoot="/nix/store/22222222222222222222222222222222-bubblewrap"
func manifest()RendererManifest{return RendererManifest{bwrapRoot+"/bin/bwrap",runtimeRoot+"/bin/peer",[]string{runtimeRoot,depRoot}}}
func TestRendererArgs(t *testing.T){m:=manifest();a,e:=rendererArgs(m);if e!=nil{t.Fatal(e)};for _,s:=range []string{"--unshare-user","--unshare-pid","--unshare-net","--unshare-ipc","--unshare-uts","--unshare-cgroup","--disable-userns","--die-with-parent","--new-session","--clearenv","--cap-drop","--ro-bind","--size","67108864"}{if !slices.Contains(a,s){t.Fatal(s)}};for _,s:=range []string{"--share-net","--bind","--bind-try","--ro-bind-try","--unshare-user-try","--not-a-security-boundary","/home","/run/user","/sys","DISPLAY","WAYLAND_DISPLAY","--no-sandbox"}{if slices.Contains(a,s){t.Fatal(s)}};if a[len(a)-2]!="--"||a[len(a)-1]!=m.Executable{t.Fatal(a)};if strings.Count(strings.Join(a," "),"--ro-bind ")!=2{t.Fatal(a)}}
func TestRendererInvalidManifest(t *testing.T){for _,change:=range []func(*RendererManifest){func(m *RendererManifest){m.Executable="/bin/sh"},func(m *RendererManifest){m.Bubblewrap="bwrap"},func(m *RendererManifest){m.Executable=runtimeRoot+"/../outside"},func(m *RendererManifest){m.Closure=[]string{"/nix/store"}},func(m *RendererManifest){m.Closure=[]string{depRoot}},func(m *RendererManifest){m.Closure=append(m.Closure,runtimeRoot)},func(m *RendererManifest){m.Closure=append(m.Closure,"/home")}}{m:=manifest();change(&m);if _,e:=rendererArgs(m);e==nil{t.Fatal(m)}}}
func TestRendererDeniedClosesPeer(t *testing.T){a,b:=net.Pipe();defer b.Close();if e:=runRenderer(context.Background(),manifest(),a,func()bool{return false});e==nil{t.Fatal("admission bypass")};if _,e:=b.Read(make([]byte,1));e==nil{t.Fatal("peer left open")}}
