-- Initial schema (SQLite).
PRAGMA foreign_keys = ON;

CREATE TABLE authors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL
);

CREATE TABLE books (
  id INTEGER PRIMARY KEY,
  author_id INTEGER NOT NULL REFERENCES authors(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  isbn TEXT UNIQUE,
  draft
);

CREATE TABLE tags (id INTEGER PRIMARY KEY, label TEXT);

CREATE TRIGGER books_ai AFTER INSERT ON books BEGIN
  INSERT INTO tags (label) VALUES ('new');
  UPDATE books SET draft = 0 WHERE id = new.id;
END;
