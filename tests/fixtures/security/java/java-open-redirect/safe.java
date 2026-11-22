import javax.servlet.http.HttpServletResponse;
import org.springframework.web.bind.annotation.*;

@Controller
class LoginController {
  @PostMapping("/login")
  String login(@RequestParam String user) {
    return "redirect:/home";
  }

  void back(HttpServletResponse response, String configuredHome) throws Exception {
    response.sendRedirect(configuredHome);
  }
}
