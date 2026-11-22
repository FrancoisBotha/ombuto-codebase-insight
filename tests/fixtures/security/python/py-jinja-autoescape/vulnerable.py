# Fixture for py-jinja-autoescape. Never executed.
import jinja2
from jinja2 import Environment, FileSystemLoader

plain = jinja2.Environment(loader=FileSystemLoader("templates"))  # expect-match
off = Environment(loader=FileSystemLoader("templates"), autoescape=False)  # expect-match
