# async/blocking-call-in-async: negative (Python). Async APIs, or blocking
# calls outside async functions.
import asyncio
import time
import httpx
import subprocess


async def retry_later():
    await asyncio.sleep(2)


async def fetch_profile(user_id):
    async with httpx.AsyncClient() as client:
        return (await client.get(f"/users/{user_id}")).json()


def build(ref):
    subprocess.run(["git", "checkout", ref], check=True)
    time.sleep(1)


async def run(cmd):
    proc = await asyncio.create_subprocess_exec(*cmd)
    return await proc.wait()
