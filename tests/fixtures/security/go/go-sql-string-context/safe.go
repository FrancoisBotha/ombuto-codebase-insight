// Safe counterpart for go-sql-string-context: bound parameters.
package store

import (
	"context"
	"database/sql"
)

func find(ctx context.Context, db *sql.DB, name string) {
	db.QueryRowContext(ctx, "SELECT id FROM users WHERE name = $1", name)
	db.ExecContext(ctx, "UPDATE users SET seen = now() WHERE name = $1", name)
}
