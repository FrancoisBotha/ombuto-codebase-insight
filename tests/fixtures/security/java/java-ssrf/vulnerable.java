import java.net.URL;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.client.RestTemplate;

@RestController
class PreviewController {
  private final RestTemplate rest = new RestTemplate();

  @GetMapping("/preview")
  String preview(@RequestParam String url) {
    return rest.getForObject(url, String.class); // expect-match
  }

  Object open(@RequestParam("u") String target) throws Exception {
    return new URL(target).openConnection(); // expect-match
  }
}
