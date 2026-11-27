# collections/mutate-while-iterating: positive. Each line marked "finding"
# mutates the collection its loop is iterating.


def drop_done(tasks):
    for t in tasks:
        if t.done:
            tasks.remove(t)  # finding: the next item is skipped


def grow(queue):
    for item in queue:
        queue.append(item.child)  # finding


def prune(cache):
    for key in cache:
        cache.pop(key)  # finding: RuntimeError, dict changed size


def drain_comprehension(xs):
    return [xs.pop() for x in xs]  # finding


def nested(rows, cols):
    for r in rows:
        for c in cols:
            if r == c:
                rows.insert(0, c)  # finding


def seen_set(seen):
    for s in seen:
        seen.discard(s)  # finding: RuntimeError, set changed size
