-- Migration (SQLite): columns, then a table rebuild that makes authors.name unique.
ALTER TABLE books ADD COLUMN published_at INTEGER;
ALTER TABLE books DROP COLUMN draft;
ALTER TABLE books RENAME COLUMN title TO name;

CREATE TABLE authors_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  bio TEXT
);
INSERT INTO authors_new (id, name) SELECT id, name FROM authors;
DROP TABLE authors;
ALTER TABLE authors_new RENAME TO authors;

DROP TABLE IF EXISTS tags;
CREATE VIRTUAL TABLE book_fts USING fts5(name);
