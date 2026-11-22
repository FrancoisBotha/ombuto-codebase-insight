# Fixture for py-path-traversal. Never executed.
from flask import request, send_file


@app.route("/download")
def download():
    name = request.args["file"]
    return send_file("/srv/files/" + name)  # expect-match


@router.get("/read")
def read(path: str):
    with open(path) as f:  # expect-match
        return f.read()
