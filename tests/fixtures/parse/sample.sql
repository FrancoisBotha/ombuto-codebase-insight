-- Users table.
CREATE TABLE users (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    score INTEGER
);

CREATE INDEX ix_users_name ON users(name);

-- Active users.
CREATE VIEW active_users AS
SELECT id, name FROM users WHERE name IS NOT NULL;

CREATE MATERIALIZED VIEW top_users AS
SELECT id FROM users WHERE score > 10;

CREATE FUNCTION classify(n integer, m integer) RETURNS integer AS $$
    SELECT CASE
        WHEN n > 0 AND m > 0 OR n < -5 THEN 1
        WHEN n = 0 THEN 0
        ELSE -1
    END;
$$ LANGUAGE sql;

CREATE PROCEDURE cleanup() LANGUAGE SQL AS $$
    DELETE FROM users WHERE name IS NULL;
$$;

SELECT id FROM users u JOIN users v ON u.id = v.id WHERE u.id > 1 AND (v.id < 5 OR v.id > 9);
