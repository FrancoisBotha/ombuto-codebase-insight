// Fixture for go-pprof-exposed. Never executed.
package main

import (
	"net/http"
	_ "net/http/pprof" // expect-match
)

func main() {
	http.ListenAndServe(":8080", nil)
}
