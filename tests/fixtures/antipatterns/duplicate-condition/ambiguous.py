# logic/duplicate-condition: ambiguous. A call, await or walrus in the chain
# may change the answer, so the rule stays silent.


def calls(queue):
    if queue.empty():
        return 1
    elif queue.empty():
        return 2
    return 0


async def awaited(load):
    if await load():
        return 1
    elif await load():
        return 2
    return 0


def walrus(it):
    if (n := it.step) > 3:
        return 1
    elif (n := it.step) > 3:
        return 2
    return n


def call_elsewhere(state, refresh):
    if state.ready:
        return 1
    elif refresh(state):
        return 2
    elif state.ready:
        return 3
    return 0
