import copy
import importlib.util
import json
import pathlib
import unittest
import uuid

spec = importlib.util.spec_from_file_location('audit', pathlib.Path(__file__).with_name('check-kas-audit.py'))
audit = importlib.util.module_from_spec(spec)
spec.loader.exec_module(audit)


def uid(n):
    return str(uuid.UUID(int=n))


def fixture():
    p = {}
    logs = []
    for i, case in enumerate(audit.CASES, 1):
        row = dict(requestID=uid(i), actorID='alice' if case in ('entitled', 'restart') else 'bob',
                   policyID=uid(20 if case == 'control' else 21), kaoID='0', keyID='fixture-pq',
                   policyBinding='control-binding' if case == 'control' else 'restricted-binding')
        p[case] = row
        md = dict(kao_id=row['kaoID'], keyID=row['keyID'], policyBinding=row['policyBinding'],
                  sessionKeyType='mlkem:1024', policy_verified=True, suspected_tamper=False)
        if case == 'denied':
            md['failure_reason'] = 'policy_denied'
        logs.append(dict(audit=dict(requestID=row['requestID'], actor=dict(id=row['actorID']),
                                    object=dict(id=row['policyID'], type='key_object'),
                                    action=dict(type='rewrap', result='failure' if case == 'denied' else 'success'), eventMetaData=md)))
    return p, logs


def check(p, logs):
    audit.verify(audit.plan(json.dumps(p)), (json.dumps(v) if isinstance(v, dict) else v for v in logs))


class AuditTests(unittest.TestCase):
    def test_correlated_window(self):
        p, logs = fixture()
        check(p, [{'msg': 'startup'}] + logs[::-1])

    def test_negative_events(self):
        p, logs = fixture()
        for field, key, bad in [('eventMetaData', 'sessionKeyType', v) for v in ('rsa:2048', 'ec:secp256r1', 'mlkem:768', 'hybrid', '')] + [
            ('eventMetaData', 'policy_verified', 1), ('eventMetaData', 'suspected_tamper', True),
            ('eventMetaData', 'keyID', 'wrong'), ('eventMetaData', 'kao_id', 'wrong'),
            ('eventMetaData', 'policyBinding', 'wrong'), ('actor', 'id', 'bob'),
            ('object', 'id', uid(99)), ('object', 'type', 'other'), ('action', 'result', 'error'),
        ]:
            with self.subTest(field=field, key=key, bad=bad), self.assertRaises(ValueError):
                badlogs = copy.deepcopy(logs)
                badlogs[0]['audit'][field][key] = bad
                check(p, badlogs)
        for reason in ('authz_unavailable', 'invalid_client_public_key', None):
            with self.subTest(reason=reason), self.assertRaises(ValueError):
                badlogs = copy.deepcopy(logs)
                badlogs[1]['audit']['eventMetaData']['failure_reason'] = reason
                check(p, badlogs)
        badlogs = copy.deepcopy(logs)
        badlogs[1]['audit']['action']['result'] = 'success'
        with self.assertRaises(ValueError):
            check(p, badlogs)

    def test_incomplete_or_extra_window(self):
        p, logs = fixture()
        extra = copy.deepcopy(logs[0])
        extra['audit']['requestID'] = uid(99)
        for bad in (logs[:-1], logs + [logs[0]], logs + [extra], logs + ['{"audit": {}, "audit": {}}'], logs + ['not JSON'], logs + [' ' * audit.LIMIT + '{}']):
            with self.assertRaises(ValueError):
                check(p, bad)

    def test_invalid_plan(self):
        p, logs = fixture()
        for case, field, bad in [('denied','actorID','alice'), ('control','actorID','alice'), ('restart','actorID','bob'), ('control','policyID',uid(21)), ('denied','policyBinding','other'), ('restart','kaoID','different'), ('control','keyID','different'), ('denied','requestID',uid(1)), ('entitled','requestID','not-uuid')]:
            with self.subTest(case=case, field=field), self.assertRaises(ValueError):
                badplan = copy.deepcopy(p)
                badplan[case][field] = bad
                check(badplan, logs)


if __name__ == '__main__':
    unittest.main(verbosity=2)
