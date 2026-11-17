"""Module docstring."""
import os

MAX = 3


def classify(n, *, strict=False):
    """Classifies n."""
    if n < 0 and strict or n is None:
        return "bad"
    elif n == 0:
        return "zero"
    else:
        for i in range(n):
            if i % 2:
                continue
        return "pos"


class Node:
    """A node."""

    def __init__(self, value, children=None):
        self.value = value
        self.children = children or []

    def walk(self):
        yield self
        for child in self.children:
            yield from child.walk()

    def _hidden(self):
        return [c for c in self.children if c.value]

    @staticmethod
    def make(value):
        return Node(value) if value else None


def _private(x):
    while x:
        try:
            x = x - 1
        except ValueError:
            break
    return lambda y: y if y else x
