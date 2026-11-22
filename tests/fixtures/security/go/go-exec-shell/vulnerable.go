// Fixture for go-exec-shell. Never executed.
package tools

import (
	"context"
	"net/http"
	"os/exec"
)

func run(ctx context.Context, w http.ResponseWriter, r *http.Request) {
	exec.Command("sh", "-c", r.FormValue("cmd")).Run() // expect-match
	host := r.URL.Query().Get("host")
	exec.CommandContext(ctx, "/bin/bash", "-c", "ping -c 1 "+host).Run() // expect-match
}
