class A {
  void run() {
    try {
      work();
    } catch (Exception e) {
      log(e);
    }
    try {
      work();
    } catch (final java.lang.Throwable t) {
      log(t);
    }
  }
}
