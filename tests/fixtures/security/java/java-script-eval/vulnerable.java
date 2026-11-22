import javax.script.ScriptEngine;
import javax.script.ScriptEngineManager;
import org.springframework.web.bind.annotation.*;

@RestController
class CalcController {
  private final ScriptEngine engine = new ScriptEngineManager().getEngineByName("js");

  @GetMapping("/calc")
  Object calc(@RequestParam String expr) throws Exception {
    return engine.eval(expr); // expect-match
  }

  Object rule(String body) throws Exception {
    return engine.eval("result = " + body); // expect-match
  }
}
