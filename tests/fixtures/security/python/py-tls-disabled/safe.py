# Safe counterpart for py-tls-disabled.
import ssl

import requests

a = requests.get(URL, verify=True)
b = requests.get(URL, verify="/etc/ssl/ca.pem")
ctx = ssl.create_default_context()
