# async/blocking-call-in-async: positive (Python).
import time
import requests
import subprocess
from subprocess import check_output


async def fetch_profile(user_id):
    resp = requests.get(f"https://api.example.com/users/{user_id}")
    return resp.json()


async def retry_later():
    time.sleep(2)


class Builder:
    async def build(self, ref):
        subprocess.run(["git", "checkout", ref], check=True)
        return check_output(["git", "rev-parse", "HEAD"])
