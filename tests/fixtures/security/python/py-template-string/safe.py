# Safe counterpart for py-template-string: constant template text with values
# passed as variables, and string.Template (no code).
from string import Template

from flask import Flask, render_template_string, request

app = Flask(__name__)
HELLO = "<h1>Hello {{ name }}</h1>"


@app.route("/hello")
def hello():
    return render_template_string(HELLO, name=request.args.get("name", ""))


def line(who):
    return Template(f"Hi $name, from {who}").substitute(name=who)
