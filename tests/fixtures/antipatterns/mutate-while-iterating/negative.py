# collections/mutate-while-iterating: negative. Correct code: nothing fires.


def collect(tasks, done):
    for t in tasks:
        done.append(t)  # another collection


def drain(queue):
    while queue:
        queue.pop()  # a while loop drains on purpose


def lookups(xs):
    for x in xs:
        xs.count(x)  # not a mutator


def pad_rows(rows):
    for row in rows:
        row.append(0)  # mutates the element


def copies(tasks, cache):
    for t in list(tasks):
        tasks.remove(t)
    for t in tasks[:]:
        tasks.remove(t)
    for t in tasks.copy():
        tasks.remove(t)
    for k in list(cache):
        cache.pop(k)
    for k in sorted(cache):
        cache.pop(k)


def after_the_loop(xs):
    for x in xs:
        print(x)
    xs.append(1)
