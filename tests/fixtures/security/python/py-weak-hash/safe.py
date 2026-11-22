# Safe counterpart for py-weak-hash.
import hashlib


def digest(pw, data):
    strong = hashlib.sha256(pw).hexdigest()
    etag = hashlib.md5(data, usedforsecurity=False).hexdigest()
    return strong, etag
