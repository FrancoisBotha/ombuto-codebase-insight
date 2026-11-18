class A {
    void Run() {
        try { Work(); }
        catch (IOException ex) { Log(ex); }
        var s = "catch (IOException) { }";
    }
}
