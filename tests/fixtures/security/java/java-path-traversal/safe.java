import java.io.File;
import java.nio.file.Files;
import java.nio.file.Paths;
import java.util.Map;
import org.springframework.web.bind.annotation.*;

@RestController
class DownloadController {
  private static final Map<String, String> REPORTS = Map.of("q1", "q1.pdf");

  @GetMapping("/files/{id}")
  byte[] get(@PathVariable String id) throws Exception {
    String file = REPORTS.get(id);
    return Files.readAllBytes(Paths.get("/srv/reports", file));
  }

  File local(String dir) {
    return new File(dir);
  }
}
