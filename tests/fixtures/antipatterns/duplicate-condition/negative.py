# logic/duplicate-condition: negative. No chain repeats a condition.


def distinct(a, b, c):
    if a:
        return 1
    elif b:
        return 2
    elif c:
        return 3
    return 0


def separate(a):
    if a:
        print("first")
    if a:
        print("second")


def identity_vs_equality(x):
    if x is None:
        return 1
    elif x == None:
        return 2
    return 0
