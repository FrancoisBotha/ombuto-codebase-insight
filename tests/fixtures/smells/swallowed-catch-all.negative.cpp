void f() {
  try { run(); } catch (...) { /* best effort */ }
  try { run(); } catch (...) { log(); throw; }
  try { run(); } catch (const std::exception &) {}
}
