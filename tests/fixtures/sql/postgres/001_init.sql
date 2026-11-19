-- Initial schema (Postgres).
CREATE TABLE public.organisations (
    id serial PRIMARY KEY,
    name text NOT NULL UNIQUE,
    created_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "users" (
    "id" uuid NOT NULL DEFAULT gen_random_uuid(),
    org_id integer NOT NULL,
    email character varying(255) NOT NULL,
    nickname text,
    legacy_code varchar(10) DEFAULT 'x;y',
    tags text[],
    CONSTRAINT users_pkey PRIMARY KEY (id),
    CONSTRAINT users_email_key UNIQUE (email),
    CONSTRAINT users_org_fk FOREIGN KEY (org_id) REFERENCES public.organisations (id) ON DELETE CASCADE
);

CREATE TABLE audit_log (
    id bigserial PRIMARY KEY,
    user_id uuid REFERENCES users,
    payload jsonb
);

CREATE INDEX ix_users_email ON users (lower(email));

CREATE FUNCTION touch() RETURNS trigger AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
