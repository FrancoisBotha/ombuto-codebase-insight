# Safe counterpart for py-subprocess-shell.
import subprocess


def run(path, cmd):
    subprocess.run(["ls", path])
    subprocess.run("ls -la", shell=True)
    subprocess.run(cmd, shell=False)
