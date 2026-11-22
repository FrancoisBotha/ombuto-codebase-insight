# Fixture for py-tls-disabled. Never executed.
import requests, ssl

r = requests.get(URL, verify=False)  # expect-match
ctx = ssl._create_unverified_context()  # expect-match
ctx2 = ssl.create_default_context()
ctx2.check_hostname = False  # expect-match
