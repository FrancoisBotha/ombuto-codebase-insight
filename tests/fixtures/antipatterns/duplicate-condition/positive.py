# logic/duplicate-condition: positive. Each chain repeats a condition that
# calls nothing, so the later branch can never run.


def same_name(a, b):
    if a:
        return 1
    elif b:
        return 2
    elif a:
        return 3
    return 0


def comparison(status):
    if status == "open":
        return 1
    elif status == 'open':  # quotes are unified
        return 2
    return 0


def membership(kind):
    if kind in ("a", "b"):
        return 1
    elif (kind in ("a",  "b")):
        return 2
    return 0
