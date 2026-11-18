def add(item, items=None):
    if items is None:
        items = []
    items.append(item)
    return items


def same(a, b=()):
    return a == b
