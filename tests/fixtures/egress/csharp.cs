using System.Net.Http;
using System.Net.Sockets;
class App {
    void Run(HttpClient client) {
        client.GetAsync("https://api.example"); // EGRESS
        new TcpClient("db.example", 443); // EGRESS
        cache.Get("https://not-network.example");
    }
}
