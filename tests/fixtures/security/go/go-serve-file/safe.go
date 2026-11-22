// Safe counterpart for go-serve-file: a fixed file and a FileServer.
package files

import "net/http"

func serve(w http.ResponseWriter, r *http.Request) {
	http.ServeFile(w, r, "/srv/files/index.html")
}

var static = http.FileServer(http.Dir("/srv/files"))
