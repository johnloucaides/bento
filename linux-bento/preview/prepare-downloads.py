"""Separate built-in catalog from downloadable packages; pin exact download bytes."""
import base64,gzip,hashlib,json,pathlib,subprocess,sys,tempfile,struct
root=pathlib.Path(sys.argv[1]);url=sys.argv[2]
catalog=json.loads((root/"guest/packages.json").read_text())
# Header metadata stays JSON; file contents are raw bytes, not nested base64.
def binary_archive(entries):
    table=[]; payload=bytearray()
    for e in entries:
        if "link" in e:
            table.append({"path":e["path"],"link":e["link"]})
        else:
            data=base64.b64decode(e["data"],validate=True)
            assert 0<len(data)<=8*1024*1024
            table.append({"path":e["path"],"offset":len(payload),"length":len(data)})
            payload.extend(data)
    header=json.dumps(table,separators=(",",":")).encode()
    assert 0<len(header)<=65536
    return b"BLP1"+struct.pack("<I",len(header))+header+payload
manifest={}
for package in ("zstd","git","ssh"):
    entries=catalog.pop(package)
    original_size=len(json.dumps(entries,separators=(",",":")).encode())
    if package in ("git","ssh"):
        # Buildroot post-build hook sees binaries before target-finalize strips
        # them. Strip copies here, without invalidating the cached guest build.
        with tempfile.TemporaryDirectory() as td:
            p=pathlib.Path(td)/"elf"
            seen={}
            aliases={}
            for e in entries:
                if "data" not in e: continue
                data=base64.b64decode(e["data"],validate=True)
                assert data[:6]==b"\x7fELF\x01\x01" and int.from_bytes(data[18:20],"little")==3
                p.write_bytes(data)
                subprocess.run(["strip","--strip-unneeded",str(p)],check=True)
                data=p.read_bytes()
                directory,name=e["path"].split("/")
                key=(directory,hashlib.sha256(data).hexdigest())
                if key in seen:
                    del e["data"];e["link"]=seen[key];aliases[e["path"]]=directory+"/"+e["link"]
                else:
                    seen[key]=name;e["data"]=base64.b64encode(data).decode("ascii")
            # Keep links direct, including original aliases targeting deduped entries.
            for e in entries:
                if "link" in e:
                    directory=e["path"].split("/")[0]
                    target=directory+"/"+e["link"]
                    if target in aliases:e["link"]=aliases[target].split("/")[-1]
    raw=binary_archive(entries)
    assert 0<len(raw)<=32*1024*1024, "Expanded bundle exceeds supported size: "+package
    extra=gzip.compress(raw,compresslevel=9,mtime=0)
    assert 0<len(extra)<=12*1024*1024, "Bundle exceeds supported size: "+package
    sha=hashlib.sha256(extra).hexdigest();name=f"{package}-{sha}.blp.gz"
    print(f"Binary bundle {package}: originalJSON={original_size} expanded={len(raw)} download={len(extra)}",flush=True)
    (root/"bundles"/name).write_bytes(extra);(root/"qa-fixtures"/name).write_bytes(extra)
    manifest[package]={"url":"https://bento-lab-preview.onrender.com/lab-bundles/"+name,"sha256":sha,"size":len(extra),"encoding":"gzip-blp","expandedSize":len(raw)}
# Build-time transport only: frame packer converts these bytes to native b91
# SCRIPT TEXT blocks. No nested binary encoding remains in the actual archive.
builtins={}
for package,entries in catalog.items():
    raw=binary_archive(entries);extra=gzip.compress(raw,compresslevel=9,mtime=0)
    builtins[package]={"encoding":"gzip-blp","size":len(extra),"expandedSize":len(raw),"sha256":hashlib.sha256(extra).hexdigest(),"data":base64.b64encode(extra).decode("ascii")}
    print(f"Built-in binary bundle {package}: raw={len(raw)} compressed={len(extra)}",flush=True)
(root/"assets/packages.json").write_text(json.dumps(builtins,separators=(",",":")))
alpine=(root/"qa-fixtures/alpine.tar.gz").read_bytes()
alpine_sha=hashlib.sha256(alpine).hexdigest()
assert alpine_sha==(root/"qa-fixtures/alpine.sha256").read_text().split()[0], "Alpine checksum mismatch"
manifest["alpine"]={"url":url,"sha256":alpine_sha,"size":len(alpine)}
for p in (root/"assets/downloads.json",root/"qa-fixtures/downloads.json"):p.write_text(json.dumps(manifest))
print("Pinned optional download manifest",json.dumps(manifest))
