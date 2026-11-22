// Fixture for go-path-traversal. Never executed.
package files

import (
	"net/http"
	"os"
	"path/filepath"
)

func download(w http.ResponseWriter, r *http.Request) {
	data, _ := os.ReadFile(r.URL.Query().Get("file")) // expect-match
	w.Write(data)
	name := r.FormValue("name")
	f, _ := os.Open(filepath.Join("/srv/uploads", name)) // expect-match
	defer f.Close()
}
