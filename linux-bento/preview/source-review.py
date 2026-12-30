"""Inventory source materials and flag incomplete correspondence, without publishing sources."""
import hashlib,json, pathlib,re,sys,tarfile
guest,frontend,out=map(pathlib.Path,sys.argv[1:])
report={"publication":"WITHHELD","review":"incomplete; not a legal compliance determination","archives":{},"warnings":[]}
for label,path in [("guest",guest),("frontend",frontend)]:
    if not path.is_file():
        report["warnings"].append(label+" source inventory absent")
        continue
    with path.open("rb") as stream:
        digest=hashlib.file_digest(stream,"sha256").hexdigest()
    with tarfile.open(path) as tar:
        entries=[m for m in tar.getmembers() if m.isfile()]
        entry={"sha256":digest,"bytes":path.stat().st_size,"files":len(entries)}
        if label=="guest":
            entry["source_archives"]=[{"name":m.name,"bytes":m.size} for m in entries if re.search(r"/(?:sources|host-sources)/",m.name)][:100]
            entry["manifests"]={}
            for m in entries:
                if m.name.endswith(("manifest.csv","README")) and "/legal-info/" in m.name and m.size<65536:
                    raw=tar.extractfile(m).read().decode("utf-8","replace")
                    entry["manifests"][m.name]=raw[:16000]
        else:
            entry["firmware_identification"]={}
            entry["firmware_source_materials"]=[m.name for m in entries if "/firmware/" in m.name and m.name.endswith((".tar.gz",".config",".sh","COPYING","COPYING.LESSER","correspondence.txt"))]
            for m in entries:
                if m.name.endswith(("seabios-strings.txt","vgabios-strings.txt")):
                    raw=tar.extractfile(m).read().decode("utf-8","replace")
                    entry["firmware_identification"][m.name]=[l[:160] for l in raw.splitlines() if re.search(r"bios|copyright|version|lgpl",l,re.I)][:25]
        report["archives"][label]=entry
report["warnings"].extend(["Review captured SeaBIOS source, v86 firmware recipe/config and binary identification; reproducible rebuild not asserted.","Review Buildroot legal-info warnings, external toolchain source and license terms.","Verify full third-party notices and source availability before publishing."])
out.write_text(json.dumps(report,indent=2))
