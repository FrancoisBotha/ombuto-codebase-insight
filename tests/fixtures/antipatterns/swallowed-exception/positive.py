# error-handling/swallowed-exception: every handler listed in expected.json fires.
# The spike's shown.py catch-all case, with the callee imported so it is resolved.
import db
from payments import gateway


def save(record):
    try:
        db.insert(record)
    except Exception:
        pass


def charge(card):
    try:
        gateway.charge(card)
    except:
        ...


def sync(rows):
    try:
        for row in rows:
            db.upsert(row)
    except (ValueError, Exception) as e:
        pass
