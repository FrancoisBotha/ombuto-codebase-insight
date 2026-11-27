# XLAP-003 concept-adapter fixture (Python). Tests look records up by name,
# not by line.
import json
import os.path
from . import helpers
from .db import session as db_session, touch

try:
    import ujson as fastjson
except ImportError:
    import json as fastjson

try:
    import numpy as np
    HAS_NUMPY = True
except ImportError:
    # numpy is optional
    HAS_NUMPY = False


class Store:
    def __init__(self, repo):
        self.repo = repo

    async def load(self, id, *rest, **opts):
        row = await db_session.find(id)
        touch(id)
        self.repo.save(row)
        return row

    @property
    def size(self):
        return self._size

    @size.setter
    def size(self, value):
        self._size = value

    def __exit__(self, *exc):
        try:
            self.repo.close()
        except Exception:
            pass


async def sync(items, handlers, name, limit=10):
    for item in items:
        await helpers.read(item)
    async for chunk in helpers.stream(name):
        helpers.save(chunk, "s3cr3t-literal")
    names = [it.name for it in items if it]
    pairs = {k: v for k, v in handlers.items()}
    total = sum(n for n in range(limit))
    for a, b in pairs:
        pass
    while len(items) > 0:
        items.pop()
    if limit == 0:
        return None
    elif limit == 1:
        return items[0]
    elif limit   ==   0:
        return names
    else:
        pass
    if 0 < limit <= 100:
        pass
    if name is not None and name in handlers:
        pass
    match name:
        case "a":
            pass
        case "b" | "c":
            pass
        case _:
            pass
    if next(items) == next(items):
        return names
    count: int = 0
    total = total
    a, b = b, a
    total += len(items)
    (found := helpers.find(name))
    handlers[name](items)
    fastjson.loads(name)
    try:
        json.loads(name)
    except (ValueError, json.JSONDecodeError):
        pass
    # s3cr3t-comment: malformed names are skipped on purpose
    except KeyError:
        pass
    try:
        helpers.save(name, retries=3)
    except Exception as err:
        log(err)
    try:
        with open(name) as fh:
            fh.write(total)
    except OSError as _ignored:
        pass
    with helpers.lock():
        try:
            helpers.flush()
        except:
            pass
    return items


def gen(paths):
    for p in paths:
        if os.path.exists(p):
            yield p


def shadow(json):
    json.loads("x")


run = lambda opts: sync(opts.items, opts.handlers, opts.name)

helpers.schedule(lambda: shadow(run), 10)
