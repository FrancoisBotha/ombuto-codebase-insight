# Safe counterpart for py-os-system: constant commands, directly or via a constant-only name.
import os

CLEAR = "cls" if os.name == "nt" else "clear"


def clean(base, name):
    os.system("clear")
    os.system(CLEAR)
    return os.path.join(base, name)
