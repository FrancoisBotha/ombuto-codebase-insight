import javax.crypto.Cipher;

class Crypto {
  Cipher des() throws Exception {
    return Cipher.getInstance("DES/CBC/PKCS5Padding"); // expect-match
  }

  Cipher ecb() throws Exception {
    return Cipher.getInstance("AES/ECB/PKCS5Padding"); // expect-match
  }

  Cipher bare() throws Exception {
    return Cipher.getInstance("AES"); // expect-match
  }
}
