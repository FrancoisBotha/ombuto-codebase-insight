// Fixture for go-sql-string-context. Never executed.
package store

import (
	"context"
	"database/sql"
	"fmt"
)

func find(ctx context.Context, db *sql.DB, name string) {
	db.QueryRowContext(ctx, "SELECT id FROM users WHERE name = '"+name+"'") // expect-match
	db.ExecContext(ctx, fmt.Sprintf("UPDATE users SET seen = now() WHERE name = '%s'", name)) // expect-match
}
