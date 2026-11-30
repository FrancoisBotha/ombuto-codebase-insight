void f() {
  try { run(); } catch (...) {}
  try {
    run();
  } catch ( ... ) {
  }
}
