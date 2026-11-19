-- Migration: add, drop and alter columns and constraints (Postgres).
ALTER TABLE users ADD COLUMN updated_at timestamptz;
ALTER TABLE users DROP COLUMN legacy_code;
ALTER TABLE users ALTER COLUMN nickname TYPE varchar(50);
ALTER TABLE users ALTER COLUMN nickname SET NOT NULL;
ALTER TABLE ONLY public.users DROP CONSTRAINT users_email_key;
ALTER TABLE users ADD CONSTRAINT users_nickname_key UNIQUE (nickname);

CREATE TABLE projects (
    id serial PRIMARY KEY,
    owner_id uuid NOT NULL
);
ALTER TABLE projects ADD CONSTRAINT projects_owner_fk FOREIGN KEY (owner_id) REFERENCES users (id);
DROP TABLE audit_log;
ALTER TABLE users RENAME COLUMN nickname TO handle;

CREATE TABLE broken (id int,, name text);
