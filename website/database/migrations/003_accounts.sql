-- User accounts: e-mail + password and/or linked Google / Apple identities.

CREATE TABLE IF NOT EXISTS users (
  id                   TEXT PRIMARY KEY,
  email                TEXT NOT NULL UNIQUE,          -- always stored lower-case
  email_verified_at    TIMESTAMPTZ,
  password_hash        TEXT,                          -- NULL for accounts that only use Google / Apple
  name                 TEXT NOT NULL DEFAULT '',
  -- consent evidence: when the person confirmed being of legal age, and the current
  -- marketing choice with the moment it was last made
  age_confirmed_at     TIMESTAMPTZ,
  marketing_opt_in     BOOLEAN NOT NULL DEFAULT FALSE,
  marketing_changed_at TIMESTAMPTZ,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS identities (
  provider   TEXT NOT NULL,                           -- 'google' | 'apple'
  subject    TEXT NOT NULL,                           -- the provider's stable user id (sub)
  user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  email      TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, subject)
);

-- Sessions are opaque random tokens; only their SHA-256 is stored.
CREATE TABLE IF NOT EXISTS sessions (
  id         TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind       TEXT NOT NULL DEFAULT 'cookie',          -- 'cookie' (web) | 'bearer' (API clients)
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL
);

-- Single-use e-mail verification and password reset tokens, stored hashed.
CREATE TABLE IF NOT EXISTS auth_tokens (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind       TEXT NOT NULL CHECK (kind IN ('verify', 'reset')),
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at    TIMESTAMPTZ
);

ALTER TABLE orders ADD COLUMN IF NOT EXISTS user_id TEXT REFERENCES users (id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS identities_user_idx ON identities (user_id);
CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions (user_id);
CREATE INDEX IF NOT EXISTS auth_tokens_user_idx ON auth_tokens (user_id, kind);
CREATE INDEX IF NOT EXISTS orders_user_idx ON orders (user_id);
CREATE INDEX IF NOT EXISTS orders_email_idx ON orders (email);
