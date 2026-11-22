import java.security.SecureRandom;
import java.util.Random;

class Tokens {
  private final SecureRandom secure = new SecureRandom();

  String resetToken() {
    String token = Long.toHexString(secure.nextLong());
    return token;
  }

  int shuffleSeed() {
    Random random = new Random();
    return random.nextInt(10);
  }
}
