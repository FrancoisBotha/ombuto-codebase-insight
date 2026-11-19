from typing import ClassVar, Optional

import models


class Base:
    pass


class Account(Base, models.Auditable, metaclass=Meta):
    """An account."""

    owner: "User"
    balance: float = 0.0
    tags: list[Tag]
    _cache = {}
    __lock: Optional[Lock] = None
    limit: ClassVar[int] = 10

    def __init__(self, owner, history: History):
        self.owner = owner
        self.history: list[Entry] = []
        self._pending = None
        self.__token = make_token()
        if owner:
            self.history = []

        def helper():
            self.ignored = 1

    def deposit(self, amount) -> Receipt:
        return Receipt(amount)

    def _audit(self):
        pass

    def __repr__(self) -> str:
        return "Account"

    @property
    def total(self) -> Optional[Money]:
        return None


def open_account(name) -> "Account":
    return Account(name)
