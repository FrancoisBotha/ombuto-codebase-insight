// Fixture for go-ssrf. Never executed.
package proxy

import (
	"context"
	"net/http"
)

func fetch(ctx context.Context, w http.ResponseWriter, r *http.Request) {
	resp, _ := http.Get(r.URL.Query().Get("url")) // expect-match
	defer resp.Body.Close()
	target := r.FormValue("target")
	req, _ := http.NewRequestWithContext(ctx, "GET", target, nil) // expect-match
	http.DefaultClient.Do(req)
}
