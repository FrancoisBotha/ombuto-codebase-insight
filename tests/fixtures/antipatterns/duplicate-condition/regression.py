# logic/duplicate-condition: regression. Near-misses found while building
# the rule; none may fire.


def match_cases(x):
    match x:
        case 1:
            return "a"
        case 1:
            return "b"
    return "c"


def else_block_with_if(a):
    if a:
        return 1
    else:
        if a:
            return 2
    return 0


def fstrings(x, y):
    if f"{x}" == "a":
        return 1
    elif f"{y}" == "a":
        return 2
    return 0
