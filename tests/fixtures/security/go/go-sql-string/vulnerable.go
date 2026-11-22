// Fixture for go-sql-string. Never executed.
package handlers

import (
	"database/sql"
	"fmt"
	"net/http"
)

func user(db *sql.DB, w http.ResponseWriter, r *http.Request) {
	id := r.URL.Query().Get("id")
	rows, _ := db.Query("SELECT name FROM users WHERE id = " + id) // expect-match
	defer rows.Close()
	db.Exec(fmt.Sprintf("DELETE FROM sessions WHERE user_id = %s", id)) // expect-match
}
