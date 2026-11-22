# Fixture for py-subprocess-shell. Never executed.
import subprocess
from subprocess import check_output as co


def run(cmd):
    subprocess.run(cmd, shell=True)  # expect-match
    return co(f"ls {cmd}", shell=True)  # expect-match
