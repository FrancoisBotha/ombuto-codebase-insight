// Fixture for go-template-unescaped. Never executed.
package views

import (
	"html/template"
	"net/http"
)

func comment(w http.ResponseWriter, r *http.Request) template.HTML {
	return template.HTML(r.FormValue("comment")) // expect-match
}

func banner(name string) template.HTML {
	return template.HTML("<b>" + name + "</b>") // expect-match
}
