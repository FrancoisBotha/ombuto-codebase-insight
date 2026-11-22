import java.sql.Connection;
import java.sql.Statement;
import javax.persistence.EntityManager;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.*;

@RestController
class UserController {
  private Connection conn;
  private EntityManager em;
  private JdbcTemplate jdbc;

  @GetMapping("/users")
  String find(@RequestParam String name) throws Exception {
    Statement st = conn.createStatement();
    st.executeQuery("SELECT * FROM users WHERE name = '" + name + "'"); // expect-match
    return "ok";
  }

  void remove(Statement st, String id) throws Exception {
    st.executeUpdate(String.format("DELETE FROM users WHERE id = %s", id)); // expect-match
  }

  Object byEmail(String email) {
    return em.createQuery("SELECT u FROM User u WHERE u.email = '" + email + "'").getResultList(); // expect-match
  }

  Object recent(String table) {
    return jdbc.queryForList("SELECT id FROM " + table + " WHERE created > now()"); // expect-match
  }
}
