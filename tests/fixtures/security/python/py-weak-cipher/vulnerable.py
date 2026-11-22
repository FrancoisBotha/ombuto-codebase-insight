# Fixture for py-weak-cipher. Never executed.
from Crypto.Cipher import AES, DES, ARC4
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes


def legacy(key, data):
    des = DES.new(key, DES.MODE_CBC)  # expect-match
    rc4 = ARC4.new(key)  # expect-match
    return des.encrypt(data), rc4.encrypt(data)


def hazmat(key):
    tdes = Cipher(algorithms.TripleDES(key), mode=None)  # expect-match
    ecb = Cipher(algorithms.AES(key), modes.ECB())  # expect-match
    return tdes, ecb, AES
