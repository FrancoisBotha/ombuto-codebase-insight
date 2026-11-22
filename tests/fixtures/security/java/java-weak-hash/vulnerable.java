import java.security.MessageDigest;

class Hashes {
  byte[] md5(byte[] data) throws Exception {
    return MessageDigest.getInstance("MD5").digest(data); // expect-match
  }

  byte[] sha1(byte[] data) throws Exception {
    MessageDigest md = MessageDigest.getInstance("SHA-1"); // expect-match
    return md.digest(data);
  }
}
