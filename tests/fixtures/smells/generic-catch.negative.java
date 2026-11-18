class A {
  void run() {
    try {
      work();
    } catch (java.io.IOException | IllegalStateException e) {
      log(e); // catch (Exception e) is avoided
    }
  }
}
