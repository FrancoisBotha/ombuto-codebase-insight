# Fixture (XLAP-012): every coroutine below is awaited or kept, so no finding.
import asyncio

background = set()


async def save(record):
    await asyncio.sleep(0)


def sync(record):
    return record


async def handle(record, loop):
    await save(record)
    task = asyncio.create_task(save(record))
    background.add(asyncio.create_task(save(record)))
    results = await asyncio.gather(save(record), task)
    sync(record)
    loop.add_signal_handler(2, lambda: asyncio.create_task(save(record)))
    return save(record), results


def on_done(fut):
    save(fut)  # an event handler: registered below


def register(fut):
    fut.add_done_callback(on_done)


# Top-level module code is start-up code, left alone.
asyncio.run(save(None))
save(None)
