package main

import (
	"fmt"
	"net/http"
)

type Server struct{}

func (s *Server) listItems(w http.ResponseWriter, r *http.Request) {
	fmt.Fprintln(w, "items")
}

func health(w http.ResponseWriter, r *http.Request) {
	fmt.Fprintln(w, "ok")
}

func getUser(w http.ResponseWriter, r *http.Request) {}

func routes(s *Server) *http.ServeMux {
	mux := http.NewServeMux()
	mux.HandleFunc("/items", s.listItems)
	mux.HandleFunc("GET /users/{id}", getUser)
	mux.HandleFunc("POST /users", func(w http.ResponseWriter, r *http.Request) {})
	mux.Handle("/static/", http.FileServer(http.Dir("./public")))
	return mux
}

func main() {
	http.HandleFunc("/health", health)
	http.Handle("DELETE example.com/cache", nil)
	fmt.Println("not a route")
	http.ListenAndServe(":8080", nil)
}
