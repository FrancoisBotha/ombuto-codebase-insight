"""In-process caches."""
import functools
import time
from collections import OrderedDict


class BoundedCache:
    def __init__(self, capacity):
        self.capacity = capacity
        self.items = OrderedDict()

    def get(self, key):
        if key not in self.items:
            return None
        self.items.move_to_end(key)
        return self.items[key]

    def put(self, key, value):
        self.items[key] = value
        self.items.move_to_end(key)
        if len(self.items) > self.capacity:
            self.items.popitem(last=False)


def memoize_for(seconds):
    def wrap(fn):
        store = {}

        @functools.wraps(fn)
        def inner(*args):
            hit = store.get(args)
            if hit and time.monotonic() - hit[0] < seconds:
                return hit[1]
            value = fn(*args)
            store[args] = (time.monotonic(), value)
            return value

        return inner

    return wrap
