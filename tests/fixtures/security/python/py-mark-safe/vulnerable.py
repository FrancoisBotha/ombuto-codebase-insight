# Fixture for py-mark-safe. Never executed.
from django.utils.safestring import mark_safe
from markupsafe import Markup


def render(comment):
    return mark_safe("<p>" + comment + "</p>")  # expect-match


def badge(label):
    return Markup(f"<b>{label}</b>")  # expect-match
