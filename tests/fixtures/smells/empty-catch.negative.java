class A {
  void run() {
    try {
      work();
    } catch (IllegalStateException e) {
      log(e);
    }
    try {
      work();
    } catch (IllegalArgumentException e) {
      // deliberately ignored: the value is optional
    }
  }
}
