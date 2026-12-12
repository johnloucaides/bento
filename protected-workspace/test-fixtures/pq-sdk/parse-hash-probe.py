"""Extract only an exact target fixed-output hash mismatch, never a build success."""
import base64
import re
import sys
from pathlib import Path

FAKE = 'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='
PATTERN = re.compile(r"^error: hash mismatch in fixed-output derivation '([^'\n]+)':\n[ \t]+specified:[ \t]+(sha256-[A-Za-z0-9+/]{43}=)\n[ \t]+got:[ \t]+(sha256-[A-Za-z0-9+/]{43}=)[ \t]*$", re.M)


def extract(log, drv):
    matches = PATTERN.findall(log)
    if log.count('hash mismatch in fixed-output derivation') != 1 or len(matches) != 1:
        raise ValueError('expected exactly one fixed-output mismatch')
    actual, specified, got = matches[0]
    if actual != drv or specified != FAKE or got == FAKE:
        raise ValueError('wrong derivation or hash')
    raw = base64.b64decode(got[7:], validate=True)
    if len(raw) != 32 or base64.b64encode(raw).decode() != got[7:]:
        raise ValueError('noncanonical hash')
    return got


if __name__ == '__main__':
    if len(sys.argv) != 3:
        raise SystemExit('usage: parse-hash-probe.py DRV LOG')
    try:
        print(extract(Path(sys.argv[2]).read_text(encoding='utf-8'), sys.argv[1]))
    except (ValueError, OSError) as e:
        raise SystemExit(str(e)) from None
