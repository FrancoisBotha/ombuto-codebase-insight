# Safe counterpart for py-open-redirect: fixed targets, a local path with a
# request id in it, a fixed host, and a target built from a view name.
from flask import Flask, redirect, request, url_for

app = Flask(__name__)


@app.route("/login/done")
def done():
    return redirect("/dashboard")


@app.route("/users/<uid>")
def user(uid):
    return redirect(f"/profiles/{uid}")


@app.route("/docs")
def docs():
    return redirect(f"https://docs.example.com/{request.args['page']}")


@app.route("/profile")
def profile():
    return redirect(url_for("profile_page", id=request.args["id"]))
