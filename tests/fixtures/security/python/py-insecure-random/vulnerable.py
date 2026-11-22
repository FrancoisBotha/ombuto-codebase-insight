# Fixture for py-insecure-random. Never executed.
import random
import string


def make_token():
    return "".join(random.choice(string.ascii_letters) for _ in range(32))  # expect-match


session_key = random.getrandbits(128)  # expect-match
