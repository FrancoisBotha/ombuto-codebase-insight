import javax.servlet.http.HttpServletRequest;
import javax.servlet.http.HttpServletResponse;
import org.springframework.web.bind.annotation.*;

@Controller
class LoginController {
  @PostMapping("/login")
  String login(@RequestParam String next) {
    return "redirect:" + next; // expect-match
  }

  void back(HttpServletRequest request, HttpServletResponse response) throws Exception {
    response.sendRedirect(request.getParameter("returnTo")); // expect-match
  }
}
