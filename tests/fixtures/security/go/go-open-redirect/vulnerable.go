// Fixture for go-open-redirect. Never executed.
package web

import "net/http"

func login(w http.ResponseWriter, r *http.Request) {
	http.Redirect(w, r, r.FormValue("next"), http.StatusFound) // expect-match
}

func back(w http.ResponseWriter, r *http.Request) {
	to := r.URL.Query().Get("return_to")
	http.Redirect(w, r, to, http.StatusSeeOther) // expect-match
}
