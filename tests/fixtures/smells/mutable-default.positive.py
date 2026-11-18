def add(item, items=[]):
    items.append(item)
    return items


def merge(a,
          b: dict = {}):
    return {**b, **a}
