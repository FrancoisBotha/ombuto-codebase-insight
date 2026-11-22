# Safe counterpart for py-sql-string: bound parameters, constant SQL, non-SQL text.
QUERY = "SELECT * FROM users"


def by_id(cur, uid):
    cur.execute("SELECT * FROM users WHERE id = %s", (uid,))
    cur.execute(QUERY)


def log(runner, name):
    runner.execute(f"hello {name}")
