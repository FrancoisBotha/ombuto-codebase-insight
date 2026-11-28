# async/blocking-call-in-async: ambiguous (Python) -> no finding. The
# callee can't be resolved to a modelled module.
try:
    import ujson as requests
except ImportError:
    import requests


async def fetch(url):
    return requests.get(url)


async def nap(clock):
    clock.sleep(1)


async def call(session, url):
    return session.get(url)
