# error-handling/swallowed-exception: nothing in this file may be reported.
# The spike's silent.py cases. Each protected call is resolved and has a side
# effect unless the case says otherwise, so only the named excuse keeps it silent.
import json
import os

import db
from log import log

# optional import
try:
    import ujson
except Exception:
    pass


# comment
def commented():
    try:
        db.insert(1)
    except Exception:
        # malformed rows are skipped on purpose
        pass


# intent name
def intent():
    try:
        db.insert(1)
    except Exception as _ignored:
        pass


# cleanup
def cleanup(fd):
    try:
        os.close(fd)
    except Exception:
        pass


# value-error-only (also not a catch-all)
def value_error():
    try:
        db.insert(1)
    except (ValueError, KeyError):
        pass


# an expected, narrow error (also not a catch-all)
def missing(p):
    try:
        os.remove(p)
    except FileNotFoundError:
        pass


# the handler does something
def handled():
    try:
        db.insert(1)
    except Exception as e:
        log.warning("failed: %s", e)


# fallback variant: returns a default, never this rule
def fallback(text):
    try:
        return db.load(text)
    except Exception:
        return None


# in finally
def in_finally(conn):
    try:
        conn.work()
    finally:
        try:
            db.audit(conn)
        except Exception:
            pass


# no side effect
def try_parse(text):
    try:
        return json.loads(text)
    except Exception:
        pass
    return None
