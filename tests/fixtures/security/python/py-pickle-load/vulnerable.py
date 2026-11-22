# Fixture for py-pickle-load. Never executed.
import pickle
import dill as dl


def load(path):
    with open(path, "rb") as f:
        return pickle.load(f)  # expect-match


def from_cache(blob):
    return dl.loads(blob)  # expect-match
