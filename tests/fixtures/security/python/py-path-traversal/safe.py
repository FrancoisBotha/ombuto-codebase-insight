# Safe counterpart for py-path-traversal.
from flask import send_from_directory


@app.route("/download/<name>")
def download(name):
    return send_from_directory("/srv/files", name)


def read_config(path):
    with open(path) as f:
        return f.read()
