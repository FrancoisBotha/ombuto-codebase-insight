import java.io.File;
import java.io.FileInputStream;
import java.nio.file.Files;
import java.nio.file.Paths;
import javax.servlet.http.HttpServletRequest;
import org.springframework.web.bind.annotation.*;

@RestController
class DownloadController {
  @GetMapping("/files/{name}")
  byte[] get(@PathVariable String name) throws Exception {
    return Files.readAllBytes(Paths.get("/srv/files", name)); // expect-match
  }

  void read(HttpServletRequest request) throws Exception {
    String file = request.getParameter("file");
    FileInputStream in = new FileInputStream("/srv/uploads/" + file); // expect-match
    in.close();
  }

  File upload(@RequestParam String dir) {
    return new File(dir); // expect-match
  }
}
