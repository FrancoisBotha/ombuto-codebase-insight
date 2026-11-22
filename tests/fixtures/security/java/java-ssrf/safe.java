import java.net.URL;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.client.RestTemplate;

@RestController
class PreviewController {
  private final RestTemplate rest = new RestTemplate();

  @GetMapping("/weather")
  String weather(@RequestParam String city) {
    return rest.getForObject("https://api.weather.example/v1/" + city, String.class);
  }

  Object open(String configured) throws Exception {
    return new URL(configured).openConnection();
  }
}
