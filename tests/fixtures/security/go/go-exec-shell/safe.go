// Safe counterpart for go-exec-shell: no shell, or a constant shell line.
package tools

import (
	"net/http"
	"os/exec"
)

func run(w http.ResponseWriter, r *http.Request) {
	host := r.URL.Query().Get("host")
	exec.Command("ping", "-c", "1", host).Run()
	exec.Command("sh", "-c", "uptime").Run()
}
