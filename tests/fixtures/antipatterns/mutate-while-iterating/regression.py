# collections/mutate-while-iterating: regression. Near-misses found while
# building the rule; none may fire.


def mutator_in_iterable(items):
    for x in items.pop():
        print(x)  # the mutation is the iterable, not in the body


def loop_variable_named_like_collection(groups):
    for items in groups:
        items.append(1)  # receiver is the loop variable


def same_name_different_receiver(lst, other):
    for x in lst:
        other.lst.append(x)


def comprehension_into_another(xs, out):
    return [out.append(x) for x in xs]
