# Fixture for py-weak-hash. Never executed.
import hashlib
from hashlib import sha1


def digest(pw):
    return hashlib.md5(pw.encode()).hexdigest()  # expect-match


def sig(data):
    return sha1(data).hexdigest()  # expect-match
