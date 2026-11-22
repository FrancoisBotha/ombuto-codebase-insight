# Safe counterpart for py-ssrf: fixed or configured URLs; a session lookup by request key.
import requests

from app.config import settings
from app.state import session


@app.route("/status")
def status():
    a = requests.get("https://api.example.com/v1")
    b = requests.get(settings.API_URL)
    c = session.get(request.args["key"])
    return a, b, c
