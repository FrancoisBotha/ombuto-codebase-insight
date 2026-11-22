// Safe counterpart for go-template-unescaped: constant markup, or text/template.
package views

import (
	"html/template"
	text "text/template"
)

func footer() template.HTML {
	return template.HTML("<hr><small>Example Ltd</small>")
}

func plain(s string) *text.Template {
	return text.Must(text.New("x").Parse(s))
}
