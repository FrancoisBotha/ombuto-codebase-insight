# Safe counterpart for py-yaml-load.
import json

import yaml


def read(text, f):
    a = yaml.safe_load(text)
    b = yaml.load(text, Loader=yaml.SafeLoader)
    return a, b, json.load(f)
