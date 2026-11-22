# Fixture for py-open-redirect. Never executed.
from django.http import HttpResponseRedirect
from fastapi import FastAPI
from fastapi.responses import RedirectResponse
from flask import Flask, redirect, request

app = Flask(__name__)
api = FastAPI()


@app.route("/login/done")
def done():
    return redirect(request.args.get("next") or "/")  # expect-match


def django_back(request):
    target = request.GET["next"]
    return HttpResponseRedirect(target)  # expect-match


@api.get("/go")
def go(to: str):
    return RedirectResponse(to)  # expect-match
