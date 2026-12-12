"""Qualification-only correlation of a dedicated synthetic KAS audit window.

Inputs must come from an independent trusted test supervisor and server log
collector. Not a signature verifier, client plaintext test or PQ admission.
"""
import json
import sys
import uuid
from pathlib import Path

CASES = ('entitled', 'denied', 'control', 'restart')
FIELDS = {'requestID', 'actorID', 'policyID', 'kaoID', 'keyID', 'policyBinding'}
LIMIT = 128 * 1024


def unique(pairs):
    out = {}
    for key, value in pairs:
        if key in out:
            raise ValueError('duplicate JSON field')
        out[key] = value
    return out


def decode(raw):
    if len(raw) > LIMIT:
        raise ValueError('record too large')
    return json.loads(raw, object_pairs_hook=unique,
                      parse_constant=lambda _: (_ for _ in ()).throw(ValueError('invalid JSON constant')))


def identifier(value):
    return isinstance(value, str) and 0 < len(value) <= 1024 and all(33 <= ord(c) <= 126 for c in value)


def canonical_uuid(value):
    return identifier(value) and str(uuid.UUID(value)) == value and value != str(uuid.UUID(int=0))


def plan(raw):
    p = decode(raw)
    if not isinstance(p, dict) or set(p) != set(CASES):
        raise ValueError('expected exactly four fixture cases')
    for row in p.values():
        if not isinstance(row, dict) or set(row) != FIELDS or not all(identifier(v) for v in row.values()):
            raise ValueError('invalid fixture identity')
        if not canonical_uuid(row['requestID']) or not canonical_uuid(row['policyID']):
            raise ValueError('invalid UUID')
    e, d, c, r = (p[k] for k in CASES)
    if len({v['requestID'] for v in p.values()}) != 4:
        raise ValueError('request IDs reused')
    if e['actorID'] == d['actorID'] or c['actorID'] != d['actorID'] or r['actorID'] != e['actorID']:
        raise ValueError('expected two distinct fixture actors')
    if c['policyID'] == e['policyID'] or any(v['keyID'] != e['keyID'] for v in p.values()):
        raise ValueError('control policy or recipient mismatch')
    for v in (d, r):
        if any(v[k] != e[k] for k in ('policyID', 'kaoID', 'policyBinding')):
            raise ValueError('restricted object identity mismatch')
    return p


def verify(p, stream):
    expected = {p[k]['requestID']: (k, p[k]) for k in CASES}
    seen = set()
    for index, raw in enumerate(stream, 1):
        if index > 10000:
            raise ValueError('audit window too large')
        if not raw.strip():
            continue
        record = decode(raw)
        if not isinstance(record, dict):
            raise ValueError('invalid server log record')
        if 'audit' not in record:
            continue
        event = record['audit']
        if not isinstance(event, dict) or not isinstance(event.get('action'), dict):
            raise ValueError('invalid audit event')
        if event['action'].get('type') != 'rewrap':
            continue
        rid = event.get('requestID')
        if not isinstance(rid, str) or rid not in expected or rid in seen:
            raise ValueError('extra or repeated rewrap event')
        case, want = expected[rid]
        actor, obj, md = (event.get(k) for k in ('actor', 'object', 'eventMetaData'))
        if not all(isinstance(x, dict) for x in (actor, obj, md)):
            raise ValueError('missing audit identity')
        if (actor.get('id') != want['actorID'] or obj.get('id') != want['policyID'] or obj.get('type') != 'key_object'
                or md.get('kao_id') != want['kaoID'] or md.get('keyID') != want['keyID']
                or md.get('policyBinding') != want['policyBinding']):
            raise ValueError('audit correlation mismatch')
        if md.get('sessionKeyType') != 'mlkem:1024' or md.get('policy_verified') is not True or md.get('suspected_tamper') is not False:
            raise ValueError('unqualified rewrap algorithm or policy evidence')
        if case == 'denied':
            if event['action'].get('result') != 'failure' or md.get('failure_reason') != 'policy_denied':
                raise ValueError('expected actual policy denial')
        elif event['action'].get('result') != 'success' or 'failure_reason' in md:
            raise ValueError('expected successful rewrap')
        seen.add(rid)
    if seen != set(expected):
        raise ValueError('missing correlated rewrap event')


def bounded_lines(f):
    while raw := f.readline(LIMIT + 1):
        if len(raw) > LIMIT:
            raise ValueError('log line too large')
        yield raw


def main():
    if len(sys.argv) != 3:
        raise SystemExit('usage: check-kas-audit.py EXPECTED_JSON SERVER_JSONL')
    try:
        with Path(sys.argv[1]).open('rb') as f:
            p = plan(f.read(LIMIT + 1))
        with Path(sys.argv[2]).open('rb') as f:
            verify(p, bounded_lines(f))
    except (ValueError, OSError, RecursionError, TypeError):
        raise SystemExit('KAS_AUDIT_CORRELATION_FAIL') from None
    print('KAS_AUDIT_CORRELATION_PASS (synthetic session-key evidence only)')


if __name__ == '__main__':
    main()
