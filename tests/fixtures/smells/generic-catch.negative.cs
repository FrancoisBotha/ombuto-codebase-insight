class A {
    void Run() {
        try { Work(); }
        catch (IOException ex) { Log(ex); }
        try { Work(); }
        catch (Exception ex) when (ex is TimeoutException) { Log(ex); }
    }
}
