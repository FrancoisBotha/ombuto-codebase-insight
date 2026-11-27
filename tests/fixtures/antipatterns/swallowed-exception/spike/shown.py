# Every handler listed for this file in expected.json must be reported; nothing else.
def save(record):
    try:
        db.insert(record)
    except Exception:
        pass


def charge(card):
    try:
        gateway.charge(card)
    except (TimeoutError, ConnectionError) as e:
        ...
