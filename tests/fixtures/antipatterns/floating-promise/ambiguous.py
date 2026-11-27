# Fixture (XLAP-012): async-ness can't be resolved, so no finding.
import functools

from .mailer import send_mail


def notify(user, client):
    send_mail(user)  # another module's function: not resolved here
    client.save(user)  # the receiver's type is unknown
    undefined_helper(user)


def retry(fn):
    return fn


@retry
async def flaky():
    pass


def use_flaky():
    flaky()  # a decorator may wrap it into a plain function


async def later():
    pass


later = functools.partial(print)


def use_later():
    later()  # rebound at module level


class Base:
    def run(self):
        self.missing()  # defined in a subclass


def outer(save):
    save()  # a parameter
