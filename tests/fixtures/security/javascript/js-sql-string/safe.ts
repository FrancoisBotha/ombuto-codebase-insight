// Safe counterpart for js-sql-string: bound parameters, constant SQL, and a
// GraphQL string that is not SQL.
export async function byId(pool, id: string) {
  return pool.query('SELECT * FROM users WHERE id = $1', [id]);
}

export function all(db) {
  return db.query('SELECT * FROM users');
}

export function search(client, term: string) {
  return client.query(`query { search(term: "${term}") { id } }`);
}
