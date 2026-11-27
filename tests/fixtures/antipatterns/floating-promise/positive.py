# Fixture (XLAP-012): async/floating-promise fires on each call marked "finding".
import asyncio
from asyncio import sleep as nap


async def save(record):
    await asyncio.sleep(0)


def handle(record):
    save(record)  # finding: the coroutine never runs
    asyncio.create_task(save(record))  # finding: the task may be collected mid-run


async def tick():
    asyncio.sleep(1)  # finding
    nap(1)  # finding
    await save(None)


class Worker:
    async def flush(self):
        await save(self)

    async def run(self):
        self.flush()  # finding: an async method of the same class

    @classmethod
    async def boot(cls):
        cls.start()  # finding

    @classmethod
    async def start(cls):
        await asyncio.sleep(0)
