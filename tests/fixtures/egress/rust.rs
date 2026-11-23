use std::net::TcpStream;
fn run() {
    TcpStream::connect("db.example:443"); // EGRESS
    cache.get("https://not-network.example");
}
