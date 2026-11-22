# Safe counterpart for py-django-debug (matched as proj/settings.py).
import os

# DEBUG = True
DEBUG = os.environ.get("DJANGO_DEBUG") == "1"
TEMPLATE_DEBUG = True
