// Nothing in this file may be reported.
class Silent {
    void commented() {
        try { risky(); } catch (IllegalStateException e) {
            // already shut down; nothing to do
        }
    }
    void intent() {
        try { risky(); } catch (Exception ignored) { }
    }
    void cleanup(Closeable c) {
        try { c.close(); } catch (IOException e) { }
    }
    void handled() {
        try { risky(); } catch (Exception e) { log.error("failed", e); }
    }
    Integer fallback(String s) {
        try { return Integer.parseInt(s); } catch (NumberFormatException e) { return null; }
    }
    Object reflect() {
        try { return Class.forName("x.Y"); } catch (ClassNotFoundException e) { }
        return null;
    }
}
