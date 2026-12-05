#!/usr/bin/env python3
"""Append a trusted, deterministic initramfs overlay to the verified base image."""
import gzip, pathlib, sys
base, init, launcher, out = map(pathlib.Path, sys.argv[1:])
archive=bytearray()
def add(name,data,mode,ino):
    name=name.encode()+b"\0"
    fields=[ino,mode,0,0,1,0,len(data),0,0,0,0,len(name),0]
    archive.extend(b"070701"+b"".join(f"{n:08x}".encode() for n in fields)+name)
    archive.extend(b"\0"*(-len(archive)%4))
    archive.extend(data)
    archive.extend(b"\0"*(-len(archive)%4))
add("init",init.read_bytes(),0o100755,1)
add("sbin/bento-drop",launcher.read_bytes(),0o100755,2)
add("TRAILER!!!",b"",0,3)
out.write_bytes(base.read_bytes()+gzip.compress(bytes(archive),mtime=0))
