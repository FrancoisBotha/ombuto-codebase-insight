class ToolController {
  void list() throws Exception {
    Runtime.getRuntime().exec("ls -l /var/log");
  }

  void ping(String host) throws Exception {
    new ProcessBuilder("ping", "-c", "1", host).start();
  }

  void other(Executor executor, String job) {
    executor.exec(job);
  }
}
