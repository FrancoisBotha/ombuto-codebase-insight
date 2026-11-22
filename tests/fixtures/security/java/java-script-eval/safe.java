import javax.script.Bindings;
import javax.script.ScriptEngine;

class CalcController {
  private ScriptEngine engine;

  Object calc(int a, int b) throws Exception {
    Bindings bindings = engine.createBindings();
    bindings.put("a", a);
    bindings.put("b", b);
    return engine.eval("a + b", bindings);
  }
}
