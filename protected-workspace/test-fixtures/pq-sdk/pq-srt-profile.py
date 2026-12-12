"""Synthetic candidate SRT proof boundary, not an OpenTDF plug-in.

RFC 9964 compact ML-DSA-87 JWS; a deliberately restricted JWT profile.
The trusted broker must bind subject, KAS, request body, key and one-time
challenge independently. Provider callback is trusted, not guest supplied.
"""
import base64
import json
import re
import threading
from dataclasses import dataclass

# RFC 9881 ML-DSA-87 SPKI, absent parameters, 2592-byte public key.
SPKI_PREFIX = bytes.fromhex('30820a32300b060960864801650304031303820a2100')
SIGNATURE_BYTES = 4627
LIMIT = 128 * 1024


def b64decode(value):
    if not re.fullmatch(rb'[A-Za-z0-9_-]+', value):
        raise ValueError('noncanonical base64url')
    raw = base64.urlsafe_b64decode(value + b'=' * (-len(value) % 4))
    if base64.urlsafe_b64encode(raw).rstrip(b'=') != value:
        raise ValueError('noncanonical base64url')
    return raw


def unique(pairs):
    result = {}
    for k, v in pairs:
        if k in result:
            raise ValueError('duplicate member')
        result[k] = v
    return result


def object_json(raw):
    def reject(_):
        raise ValueError('invalid constant')
    obj = json.loads(raw.decode('utf-8'), object_pairs_hook=unique, parse_constant=reject)
    if not isinstance(obj, dict):
        raise ValueError('expected object')
    return obj


@dataclass(frozen=True)
class Binding:
    kid: str
    subject: str
    audience: str
    challenge: str
    body: str
    public_spki: bytes


class OneShotProof:
    """One trusted challenge instance. No durable/global replay protection."""
    def __init__(self, binding, verify_signature):
        if (not isinstance(binding, Binding) or not all(isinstance(v, str) and v and len(v) <= 65536 for v in
                (binding.kid, binding.subject, binding.audience, binding.challenge, binding.body))
                or not re.fullmatch(r'[0-9a-f]{64}', binding.challenge)
                or not isinstance(binding.public_spki, bytes)
                or len(binding.public_spki) != len(SPKI_PREFIX) + 2592
                or not binding.public_spki.startswith(SPKI_PREFIX)):
            raise ValueError('invalid trusted binding')
        self._binding = binding
        self._verify = verify_signature
        self._used = False
        self._lock = threading.Lock()

    def accept(self, token, now):
        with self._lock:
            if self._used:
                return False
            try:
                if type(now) is not int or not isinstance(token, bytes) or len(token) > LIMIT:
                    return False
                h, p, s = token.split(b'.')
                header, claims, sig = object_json(b64decode(h)), object_json(b64decode(p)), b64decode(s)
                b = self._binding
                if header != {'alg': 'ML-DSA-87', 'kid': b.kid, 'typ': 'JWT'} or len(sig) != SIGNATURE_BYTES:
                    return False
                if set(claims) != {'sub', 'aud', 'jti', 'iat', 'exp', 'requestBody'}:
                    return False
                if any(claims[k] != v for k, v in {'sub': b.subject, 'aud': b.audience, 'jti': b.challenge, 'requestBody': b.body}.items()):
                    return False
                iat, exp = claims['iat'], claims['exp']
                if type(iat) is not int or type(exp) is not int or not (0 <= iat <= now < exp <= iat + 60):
                    return False
                if self._verify(b.public_spki, h + b'.' + p, sig) is not True:
                    return False
            except Exception:
                return False
            self._used = True
            return True
