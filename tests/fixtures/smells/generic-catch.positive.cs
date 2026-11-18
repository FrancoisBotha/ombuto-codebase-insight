class A {
    void Run() {
        try { Work(); }
        catch (Exception ex) { Log(ex); }
        try { Work(); }
        catch { Log(null); }
    }
}
