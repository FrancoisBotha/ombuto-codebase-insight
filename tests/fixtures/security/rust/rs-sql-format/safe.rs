// Safe counterpart for rs-sql-format: bound parameters and constant SQL.
fn remove(conn: &rusqlite::Connection, id: &str) {
    conn.execute("DELETE FROM users WHERE id = ?1", [id]).unwrap();
}

async fn find(pool: &sqlx::PgPool, name: String) {
    sqlx::query("SELECT * FROM users WHERE name = $1")
        .bind(name)
        .fetch_all(pool)
        .await
        .unwrap();
    let table = "users";
    sqlx::query(&format!("SELECT count(*) FROM {}", table)).fetch_one(pool).await.unwrap();
}
