// Fixture for rs-sql-format. Never executed.
fn remove(conn: &rusqlite::Connection, id: &str) {
    conn.execute(&format!("DELETE FROM users WHERE id = {}", id), []).unwrap(); // expect-match
}

async fn find(pool: &sqlx::PgPool, name: String) {
    sqlx::query(&format!("SELECT * FROM users WHERE name = '{name}'")) // expect-match
        .fetch_all(pool)
        .await
        .unwrap();
}
