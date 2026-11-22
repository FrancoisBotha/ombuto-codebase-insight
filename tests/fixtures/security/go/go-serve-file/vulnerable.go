// Fixture for go-serve-file. Never executed.
package files

import "net/http"

func serve(w http.ResponseWriter, r *http.Request) {
	http.ServeFile(w, r, "/srv/files/"+r.URL.Query().Get("f")) // expect-match
}
