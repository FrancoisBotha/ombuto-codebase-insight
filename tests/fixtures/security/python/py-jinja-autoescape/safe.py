# Safe counterpart for py-jinja-autoescape: autoescape on, or chosen by file name.
import jinja2
from jinja2 import Environment, FileSystemLoader, select_autoescape

on = jinja2.Environment(loader=FileSystemLoader("templates"), autoescape=True)
by_name = Environment(loader=FileSystemLoader("templates"), autoescape=select_autoescape(["html", "xml"]))
