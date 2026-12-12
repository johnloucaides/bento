"""Offline qualification of actual Go executable build metadata, not a CBOM."""
import re
import sys
from pathlib import Path

BASE = "github.com/opentdf/platform/"
EXPECTED = {BASE + "sdk": "v0.37.0", BASE + "lib/ocrypto": "v0.15.0", BASE + "protocol/go": "v0.45.0"}
MODULES = {"opentdf": BASE + "service", "otdfctl": BASE + "otdfctl"}


def check(raw: str, name: str) -> None:
    lines = raw.splitlines()
    if not lines or len(lines[0].split()) < 2:
        raise ValueError("missing Go build header")
    version = re.fullmatch(r"go1\.26\.(\d+)", lines[0].split()[-1])
    if not version or int(version[1]) != 12:
        raise ValueError("unapproved Go version")
    main = []
    paths = []
    deps = {}
    for line in lines[1:]:
        fields = line.split()
        if not fields:
            continue
        kind = fields[0]
        if kind == "=>":
            raise ValueError("module replacement not permitted")
        if kind in ("path", "mod", "dep"):
            if len(fields) < (2 if kind == "path" else 3):
                raise ValueError("malformed module metadata")
            if kind == "path":
                paths.append(fields[1])
            elif kind == "mod":
                main.append(fields[1])
            else:
                if fields[1] in deps:
                    raise ValueError("duplicate module metadata")
                deps[fields[1]] = fields[2]
    if main != [MODULES[name]] or paths != [MODULES[name]]:
        raise ValueError("wrong executable module")
    for module, wanted in EXPECTED.items():
        if deps.get(module) != wanted:
            raise ValueError("unexpected or missing dependency: " + module)


if __name__ == "__main__":
    if len(sys.argv) != 3 or sys.argv[1] not in MODULES:
        raise SystemExit("usage: check-build-info.py opentdf|otdfctl BUILD_INFO_FILE")
    try:
        check(Path(sys.argv[2]).read_text(encoding="utf-8"), sys.argv[1])
    except (ValueError, OSError) as e:
        raise SystemExit(str(e)) from None
    print("CANDIDATE_BUILD_INFO_PASS", sys.argv[1])
