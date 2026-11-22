# Fixture for py-template-string. Never executed.
import jinja2
from flask import Flask, render_template_string, request

app = Flask(__name__)


@app.route("/hello")
def hello():
    name = request.args.get("name", "")
    return render_template_string(f"<h1>Hello {name}</h1>")  # expect-match


@app.route("/preview")
def preview():
    return render_template_string(request.form["template"])  # expect-match


def page(title):
    return jinja2.Template("<title>%s</title>" % title).render()  # expect-match
