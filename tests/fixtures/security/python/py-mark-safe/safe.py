# Safe counterpart for py-mark-safe: constant markup, and escaping helpers.
from django.utils.html import format_html
from django.utils.safestring import mark_safe
from markupsafe import Markup


def render(comment, label):
    br = mark_safe("<br>")
    p = format_html("<p>{}</p>", comment)
    b = Markup("<b>{}</b>").format(label)
    return br, p, b
