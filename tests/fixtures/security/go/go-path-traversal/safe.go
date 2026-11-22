// Safe counterpart for go-path-traversal: fixed paths and configured folders.
package files

import (
	"net/http"
	"os"
	"path/filepath"
)

type config struct{ Root string }

func download(cfg config, w http.ResponseWriter, r *http.Request) {
	data, _ := os.ReadFile("/srv/static/index.html")
	w.Write(data)
	f, _ := os.Open(filepath.Join(cfg.Root, "report.csv"))
	defer f.Close()
}
