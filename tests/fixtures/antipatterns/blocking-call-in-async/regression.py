# async/blocking-call-in-async: regression (Python). Blocking work handed to
# a thread (a nested sync def or a lambda) is the fix, not the bug; a
# relative `requests` module is the app's own.
import asyncio
import time
from . import requests


async def slow_job():
    def work():
        time.sleep(1)

    await asyncio.to_thread(work)


async def fetch(url):
    return await asyncio.get_running_loop().run_in_executor(None, lambda: time.sleep(1))


async def local(url):
    return requests.get(url)
