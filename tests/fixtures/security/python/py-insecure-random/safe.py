# Safe counterpart for py-insecure-random: randomness that guards nothing, and secrets for tokens.
import random
import secrets

delay = random.uniform(0.1, 0.5)


def shuffle(items):
    random.shuffle(items)
    return items


token = secrets.token_urlsafe(32)
