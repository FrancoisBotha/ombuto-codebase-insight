// Safe counterpart for go-ssrf: fixed hosts.
package proxy

import "net/http"

const statusURL = "https://status.example.com/api"

func fetch(w http.ResponseWriter, r *http.Request) {
	resp, _ := http.Get(statusURL)
	defer resp.Body.Close()
	req, _ := http.NewRequest("GET", "https://api.example.com/v1/items", nil)
	http.DefaultClient.Do(req)
}
