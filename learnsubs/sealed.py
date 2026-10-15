"""The archive's sealed learnsub: the timings file with its subtitle text, gzipped and encrypted with a key only a
copy of the video can give (web/src/lib/fingerprint.ts `fileKey`, opened by web/src/lib/sealed.ts).

  b"LSE1" + 12-byte nonce + AES-256-GCM(gzip(JSON))
"""
import gzip
import json
import os

MAGIC = b"LSE1"


def seal(obj, key_hex: str) -> bytes:
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    nonce = os.urandom(12)
    plain = gzip.compress(json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode())
    return MAGIC + nonce + AESGCM(bytes.fromhex(key_hex)).encrypt(nonce, plain, None)


def unseal(data: bytes, key_hex: str):
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    if data[:4] != MAGIC:
        raise ValueError("not a sealed learnsub")
    return json.loads(gzip.decompress(AESGCM(bytes.fromhex(key_hex)).decrypt(data[4:16], data[16:], None)))
