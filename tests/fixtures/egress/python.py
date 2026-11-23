import urllib.request as web
import socket
def run():
    web.urlopen('https://api.example') # EGRESS
    socket.create_connection(('db.example', 443)) # EGRESS
    cache.get('https://not-network.example')
    client.request('https://not-network.example')
