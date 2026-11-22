# Safe counterpart for py-weak-cipher: AES in GCM mode, ChaCha20, and AEAD helpers.
import os

from Crypto.Cipher import AES
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM


def encrypt(key, data):
    nonce = os.urandom(12)
    a = AES.new(key, AES.MODE_GCM, nonce=nonce)
    b = Cipher(algorithms.AES(key), modes.GCM(nonce))
    c = Cipher(algorithms.ChaCha20(key, nonce), mode=None)
    return a.encrypt(data), b, c, AESGCM(key).encrypt(nonce, data, None)
