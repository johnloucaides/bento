import base64
import concurrent.futures
import dataclasses
import importlib.util
import json
import pathlib
import subprocess
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('srt', pathlib.Path(__file__).with_name('pq-srt-profile.py'))
srt = importlib.util.module_from_spec(spec)
spec.loader.exec_module(srt)


def run(*args):
    return subprocess.run(['openssl', *args], check=True, capture_output=True, timeout=10).stdout


def encode(raw):
    return base64.urlsafe_b64encode(raw).rstrip(b'=')


class ProofTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls.tmp.cleanup)
        cls.root = pathlib.Path(cls.tmp.name)
        for name, alg in [('good', 'ML-DSA-87'), ('wrong', 'ML-DSA-87'), ('other', 'ML-DSA-65'), ('rsa', 'RSA')]:
            run('genpkey', '-algorithm', alg, '-out', str(cls.root / name))
        pub = run('pkey', '-in', str(cls.root / 'good'), '-pubout', '-outform', 'DER')
        cls.binding = srt.Binding('fixture-key', 'synthetic-alice', 'https://synthetic.invalid/kas', 'a' * 64, '{"request":"synthetic"}', pub)
        cls.header = {'alg': 'ML-DSA-87', 'kid': cls.binding.kid, 'typ': 'JWT'}
        cls.claims = {'sub': cls.binding.subject, 'aud': cls.binding.audience, 'jti': cls.binding.challenge, 'iat': 100, 'exp': 160, 'requestBody': cls.binding.body}

    def token(self, header=None, claims=None, key='good', raw_header=None):
        h = raw_header if raw_header is not None else json.dumps(self.header if header is None else header).encode()
        p = json.dumps(self.claims if claims is None else claims).encode()
        msg = encode(h) + b'.' + encode(p)
        with tempfile.TemporaryDirectory() as d:
            inp = pathlib.Path(d) / 'input'
            inp.write_bytes(msg)
            sig = run('pkeyutl', '-sign', '-rawin', '-inkey', str(self.root / key), '-in', str(inp))
        return msg + b'.' + encode(sig)

    @staticmethod
    def verify(pub, msg, sig):
        with tempfile.TemporaryDirectory() as d:
            root = pathlib.Path(d)
            for name, val in [('pub', pub), ('msg', msg), ('sig', sig)]:
                (root / name).write_bytes(val)
            result = subprocess.run(['openssl', 'pkeyutl', '-verify', '-rawin', '-pubin', '-keyform', 'DER', '-inkey', str(root / 'pub'), '-in', str(root / 'msg'), '-sigfile', str(root / 'sig')], capture_output=True, timeout=10)
            return result.returncode == 0

    def gate(self, binding=None, verifier=None):
        return srt.OneShotProof(binding or self.binding, verifier or self.verify)

    def test_real_signature_and_one_shot_concurrency(self):
        gate = self.gate()
        token = self.token()
        with concurrent.futures.ThreadPoolExecutor(4) as pool:
            self.assertEqual(sum(pool.map(lambda _: gate.accept(token, 110), range(8))), 1)
        self.assertFalse(gate.accept(token, 110))

    def test_real_wrong_signer_and_tamper(self):
        for key in ('wrong', 'other', 'rsa'):
            with self.subTest(key=key):
                self.assertFalse(self.gate().accept(self.token(key=key), 110))
        h, p, s = self.token().split(b'.')
        raw = bytearray(srt.b64decode(s)); raw[-1] ^= 1
        self.assertFalse(self.gate().accept(h + b'.' + p + b'.' + encode(raw), 110))
        self.assertFalse(self.gate().accept(h + b'.' + encode(json.dumps(dict(self.claims, iat=101)).encode()) + b'.' + s, 110))

    def test_signed_claim_and_header_negatives(self):
        for key, val in [('alg', 'RS256'), ('alg', 'none'), ('alg', 'ML-DSA-65'), ('kid', 'other'), ('jwk', {}), ('crit', ['b64'])]:
            with self.subTest(key=key, val=val):
                self.assertFalse(self.gate().accept(self.token(header=dict(self.header, **{key: val})), 110))
        for key, val in [('sub', 'bob'), ('aud', 'other'), ('jti', 'b' * 64), ('requestBody', '{}'), ('iat', True), ('iat', 111), ('exp', 110), ('exp', 161), ('extra', 'x')]:
            with self.subTest(key=key, val=val):
                self.assertFalse(self.gate().accept(self.token(claims=dict(self.claims, **{key: val})), 110))
        self.assertFalse(self.gate().accept(self.token(raw_header=b'{"alg":"ML-DSA-87","alg":"ML-DSA-87","kid":"fixture-key","typ":"JWT"}'), 110))

    def test_encoding_provider_and_key_fail_closed(self):
        token = self.token()
        for bad in (b'', token + b'=', token + b'.x', b'A' * (srt.LIMIT + 1)):
            self.assertFalse(self.gate().accept(bad, 110))
        self.assertFalse(self.gate(verifier=lambda *_: None).accept(token, 110))
        def unavailable(*_):
            raise RuntimeError('unavailable')
        self.assertFalse(self.gate(verifier=unavailable).accept(token, 110))
        for key in ('rsa', 'other'):
            pub = run('pkey', '-in', str(self.root / key), '-pubout', '-outform', 'DER')
            with self.assertRaises(ValueError):
                self.gate(dataclasses.replace(self.binding, public_spki=pub))
        gate = self.gate()
        self.assertFalse(gate.accept(token, 160))
        self.assertTrue(gate.accept(token, 110))


if __name__ == '__main__':
    unittest.main(verbosity=2)
