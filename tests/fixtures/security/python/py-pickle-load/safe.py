# Safe counterpart for py-pickle-load: data-only JSON; pickling (not unpickling).
import json
import pickle


def save(obj):
    return pickle.dumps(obj)


def load(blob):
    return json.loads(blob)
