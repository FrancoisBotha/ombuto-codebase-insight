import java.util.Random;
import org.apache.commons.lang3.RandomStringUtils;

class Tokens {
  String resetToken() {
    String token = Long.toHexString(new Random().nextLong()); // expect-match
    return token;
  }

  String sessionId() {
    String sessionId = RandomStringUtils.randomAlphanumeric(32); // expect-match
    return sessionId;
  }
}
