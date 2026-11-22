# Fixture for py-os-system. Never executed.
import os


def clean(path):
    os.system("rm -rf " + path)  # expect-match
    return os.popen(path).read()  # expect-match
