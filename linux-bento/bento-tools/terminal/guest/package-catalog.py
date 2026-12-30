#!/usr/bin/env python3
"""Buildroot post-build hook: separate optional executables/libraries from base guest."""
import base64,json,pathlib,re,subprocess,sys
target=pathlib.Path(sys.argv[1])
out=pathlib.Path(sys.argv[2])
spec={"jq":(["jq"],["libjq.so"]),"tree":(["tree"],[]),"lua":(["lua","luac"],["liblua.so"]),"sqlite":(["sqlite3"],["libsqlite3.so"]),"zstd":(["zstd"],["libzstd.so"])}
result={}
remove=set()
for package,(commands,prefixes) in spec.items():
    entries=[]
    def add(p,where):
        data=p.read_bytes()
        if len(data)>8*1024*1024 or data[:6]!=b"\x7fELF\x01\x01" or int.from_bytes(data[18:20],"little")!=3:
            raise RuntimeError("Invalid x86 ELF package file "+str(p))
        entries.append({"path":where+"/"+p.name,"data":base64.b64encode(data).decode("ascii")})
        remove.add(p)
    for cmd in commands:
        p=target/"usr/bin"/cmd
        if not p.is_file(): raise RuntimeError("Missing package command "+str(p))
        add(p,"bin")
    for prefix in prefixes:
        for p in sorted((target/"usr/lib").glob(prefix+"*")):
            if p.is_file(): add(p,"lib")
    result[package]=entries
# Git's installed aliases normally hardlink the same large executable. Preserve
# only the main binary and native daemon/shell; recreate server aliases as symlinks.
def elf_entry(p,where,name=None):
    data=p.read_bytes()
    if len(data)>8*1024*1024 or data[:6]!=b"\x7fELF\x01\x01" or int.from_bytes(data[18:20],"little")!=3:
        raise RuntimeError("Invalid service ELF: "+str(p))
    return {"path":where+"/"+(name or p.name),"data":base64.b64encode(data).decode("ascii")}
def git_exe(name):
    for p in (target/"usr/bin"/name,target/"usr/libexec/git-core"/name,target/"usr/lib/git-core"/name):
        if p.is_file(): return p
    raise RuntimeError("Missing "+name)
git_entries=[elf_entry(git_exe(n),"bin",n) for n in ("git","git-daemon","git-shell")]
git_entries.extend({"path":"bin/"+n,"link":"git"} for n in ("git-upload-pack","git-receive-pack","git-upload-archive"))
# Keep base libraries intact (other built-in packages may use zlib), but include
# the Git-specific ABI closure for Alpine too.
for prefix in ("libz.so","libiconv.so"):
    found=set()
    for directory in ("usr/lib","lib"):
        for p in sorted((target/directory).glob(prefix+"*")):
            if p.is_file() and p.name not in found:
                git_entries.append(elf_entry(p,"lib"));found.add(p.name)
result["git"]=git_entries
result["ssh"]=[elf_entry(target/"usr/sbin/dropbear","bin","dropbear")]+[
    {"path":"bin/"+n,"link":"dropbear"} for n in ("dropbearkey","dbclient","ssh","scp","dropbearconvert")]
# Verify service closure before removing their installed paths. All Git/SSH
# executables are present only in their optional bundles after this hook.
for package in ("git","ssh"):
    available={e["path"].split("/")[-1] for e in result[package] if e["path"].startswith("lib/")}
    for entry in result[package]:
        if "link" in entry: continue
        name=entry["path"].split("/")[-1]
        if entry["path"].startswith("lib/"):
            p=next(target/d/name for d in ("usr/lib","lib") if (target/d/name).is_file())
        else: p=git_exe(name) if package=="git" else target/"usr/sbin/dropbear"
        dynamic=subprocess.check_output(["readelf","-d",str(p)],text=True)
        for needed in re.findall(r"\(NEEDED\).*\[(.*?)\]",dynamic):
            if needed in available or needed.startswith("libc.so"): continue
            if not any((target/d/needed).is_file() and (target/d/needed) not in remove for d in ("lib","usr/lib")):
                raise RuntimeError(f"Unresolved {package} dependency {needed}")
# Check all DT_NEEDED libraries against selected files or the base filesystem.
# Package dependencies are isolated by the allowlist above; reject unexpected libs.
for package,entries in result.items():
    if package in ("git","ssh"): continue
    available={e["path"].split("/")[-1] for e in entries if e["path"].startswith("lib/")}
    for entry in entries:
        p=target/"usr"/entry["path"]
        dynamic=subprocess.check_output(["readelf","-d",str(p)],text=True)
        for needed in re.findall(r"\(NEEDED\).*\[(.*?)\]",dynamic):
            if needed in available: continue
            if not any((target/d/needed).is_file() and (target/d/needed) not in remove for d in ("lib","usr/lib")):
                raise RuntimeError(f"Unresolved {package} dependency {needed}")
# Remove optional aliases too, rather than leave dangling links in the base.
for name in ('unzstd','zstdcat','zstdmt'):
    p=target/'usr/bin'/name
    if p.is_symlink() and pathlib.Path(p.readlink()).name=='zstd': remove.add(p)
# Only delete explicit optional package paths. No baseline binary is replaced.
for p in remove: p.unlink()
import shutil
for d in ("usr/libexec/git-core","usr/lib/git-core","usr/share/git-core","usr/share/gitweb"):
    p=target/d
    if p.is_dir() and not p.is_symlink(): shutil.rmtree(p)
for p in list((target/"usr/bin").glob("git*"))+[target/"usr/sbin/dropbear",target/"etc/init.d/S50dropbear",target/"etc/dropbear"]+[target/"usr/bin"/n for n in ("dropbearkey","dbclient","ssh","scp","dropbearconvert")]:
    if p.is_symlink() or p.is_file(): p.unlink()
out.write_text(json.dumps(result,separators=(",",":")))
print("Offline package catalog:", {k:len(v) for k,v in result.items()})
