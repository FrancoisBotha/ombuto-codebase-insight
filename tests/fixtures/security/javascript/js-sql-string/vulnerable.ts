// Fixture for js-sql-string. Never executed.
export function routes(app, db) {
  app.get('/user', async (req, res) => {
    const id = req.query.id;
    const rows = await db.query(`SELECT * FROM users WHERE id = ${id}`); // expect-match
    res.json(rows);
  });
}

export async function byName(pool, name: string) {
  return pool.query("SELECT * FROM users WHERE name = '" + name + "'"); // expect-match
}

export function drop(prisma, table: string) {
  return prisma.$queryRawUnsafe(`DELETE FROM ${table}`); // expect-match
}
