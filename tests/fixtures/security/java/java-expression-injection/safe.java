import org.springframework.expression.ExpressionParser;
import org.springframework.expression.spel.standard.SpelExpressionParser;

class ReportController {
  private static final String TOTAL = "order.total * 1.1";
  private final ExpressionParser parser = new SpelExpressionParser();

  Object total() {
    return parser.parseExpression(TOTAL).getValue();
  }

  Object name() {
    return parser.parseExpression("customer.name").getValue();
  }
}
