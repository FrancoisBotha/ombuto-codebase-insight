# Fixture for py-ssrf. Never executed.
from urllib.request import urlopen

import requests


@app.route("/fetch")
def fetch():
    return requests.get(request.args["url"]).text  # expect-match


@router.post("/hook")
def hook(target: str):
    return urlopen(target).read()  # expect-match
