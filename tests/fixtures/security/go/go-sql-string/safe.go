// Safe counterpart for go-sql-string: placeholders and constant SQL.
package handlers

import (
	"database/sql"
	"net/http"
)

const listUsers = "SELECT name FROM users ORDER BY name"

func user(db *sql.DB, w http.ResponseWriter, r *http.Request) {
	id := r.URL.Query().Get("id")
	rows, _ := db.Query("SELECT name FROM users WHERE id = $1", id)
	defer rows.Close()
	db.Exec("DELETE FROM sessions WHERE user_id = $1", id)
	db.Query(listUsers)
}
