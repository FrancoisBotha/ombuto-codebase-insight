import java.net.Socket;
import java.net.http.HttpClient;
class App {
    void run(HttpClient client) {
        client.send(request, handler); // EGRESS
        new Socket("db.example", 443); // EGRESS
        cache.get("https://not-network.example");
    }
}
