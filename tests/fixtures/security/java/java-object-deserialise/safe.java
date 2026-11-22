import java.io.InputStream;
import com.fasterxml.jackson.databind.ObjectMapper;

class SessionStore {
  private final ObjectMapper mapper = new ObjectMapper();

  Session load(InputStream in) throws Exception {
    return mapper.readValue(in, Session.class);
  }

  record Session(String user, long expires) {}
}
