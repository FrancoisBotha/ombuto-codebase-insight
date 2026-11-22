import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.Statement;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.*;

@RestController
class UserController {
  private static final String BASE = "SELECT * FROM users";
  private Connection conn;
  private JdbcTemplate jdbc;

  @GetMapping("/users")
  String find(@RequestParam String name) throws Exception {
    PreparedStatement ps = conn.prepareStatement("SELECT * FROM users WHERE name = ?");
    ps.setString(1, name);
    ps.executeQuery();
    return "ok";
  }

  Object recent(long id) {
    return jdbc.queryForList(BASE + " WHERE id = ?", id);
  }

  void count(Statement st) throws Exception {
    st.executeQuery(String.format("SELECT count(*) FROM %s", "users"));
  }

  void run(java.util.concurrent.Executor executor, Runnable job) {
    executor.execute(job);
  }
}
