import org.springframework.web.bind.annotation.*;

@RestController
class ToolController {
  @PostMapping("/ping")
  void ping(@RequestParam String host) throws Exception {
    Runtime.getRuntime().exec("ping -c 1 " + host); // expect-match
  }

  void run(String command) throws Exception {
    Runtime rt = Runtime.getRuntime();
    rt.exec(command); // expect-match
  }
}
