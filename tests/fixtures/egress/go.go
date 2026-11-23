package main
import h "net/http"
import "net"
func run() {
    h.Get("https://api.example") // EGRESS
    net.Dial("tcp", "db.example:443") // EGRESS
    cache.Get("https://not-network.example")
}
