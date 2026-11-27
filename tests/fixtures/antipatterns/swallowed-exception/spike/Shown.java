// Every handler listed for this file in expected.json must be reported; nothing else.
class Shown {
    void save(Record r) {
        try {
            repo.save(r);
        } catch (Exception e) {
        }
    }

    void send(Message m) {
        try {
            client.send(m);
        } catch (IOException | TimeoutException e) {
        }
    }
}
