# collections/mutate-while-iterating: ambiguous. The rule cannot be sure the
# loop and the mutation share a collection, so it stays silent.


class Bag:
    def prune(self):
        for x in self.items:
            self.items.remove(x)  # member chain, not a plain identifier


def alias(items):
    view = items
    for x in view:
        items.append(x)  # aliasing is not followed


def keys_view(cache):
    for k in cache.keys():
        cache.pop(k)  # iterable is a call result


def from_call(items):
    for x in get_items():
        items.append(x)


def del_statement(cache):
    for k in cache:
        del cache[k]  # `del` is a statement, not a Call record: not modelled yet


def get_items():
    return []
