// Safe counterpart for go-pprof-exposed: no profiling import.
package main

import "net/http"

func main() {
	http.ListenAndServe(":8080", nil)
}
