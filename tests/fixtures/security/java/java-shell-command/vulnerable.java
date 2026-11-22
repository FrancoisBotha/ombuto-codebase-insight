import java.util.List;

class Backup {
  void archive(String dir) throws Exception {
    new ProcessBuilder("sh", "-c", "tar czf /tmp/b.tgz " + dir).start(); // expect-match
  }

  void windows(String file) throws Exception {
    ProcessBuilder pb = new ProcessBuilder();
    pb.command("cmd.exe", "/c", file); // expect-match
    pb.start();
  }
}
