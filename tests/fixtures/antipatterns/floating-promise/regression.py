# Fixture (XLAP-012): look-alikes that must stay silent.
async def save():
    pass


def runner():
    def save():  # a local sync function shadows the module's coroutine
        return 1

    save()


class Store:
    async def save(self):
        pass

    def run(self):
        def inner(self):
            self.save()  # self is the nested function's own parameter

        return inner


async def gen():
    yield 1


def use_gen():
    gen()  # an async generator returns an iterator, not a coroutine


class Other:
    def save(self):
        pass

    async def go(self):
        self.save()  # the class's own save is sync
