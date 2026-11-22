import org.springframework.expression.ExpressionParser;
import org.springframework.expression.spel.standard.SpelExpressionParser;
import org.springframework.web.bind.annotation.*;

@RestController
class ReportController {
  private final ExpressionParser parser = new SpelExpressionParser();

  @GetMapping("/report")
  Object field(@RequestParam("f") String field) {
    return parser.parseExpression(field).getValue(); // expect-match
  }

  Object property(String name) {
    return parser.parseExpression("customer." + name).getValue(); // expect-match
  }
}
