from helpers import helper

setup()


class Service:
    def __init__(self, repo):
        self.repo = make_repo(repo)

    async def load(self, id):
        item = await self.repo.find(id)
        self.validate(item)
        helper(item)
        return Item(item)

    def validate(self, item):
        print(item)


def factorial(n):
    return 1 if n <= 1 else n * factorial(n - 1)


def outer():
    def inner():
        return compute()
    return inner()
