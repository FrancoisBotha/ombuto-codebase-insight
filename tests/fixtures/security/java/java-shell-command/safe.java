class Backup {
  void archive(String dir) throws Exception {
    new ProcessBuilder("tar", "czf", "/tmp/b.tgz", dir).start();
  }

  void fixed() throws Exception {
    new ProcessBuilder("sh", "-c", "uptime").start();
  }
}
