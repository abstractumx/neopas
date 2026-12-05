-- Six-digit e-mail confirmation codes. They live next to the confirmation links in
-- auth_tokens (kind 'verify_code'); `attempts` counts wrong guesses so a code can be
-- locked after a few of them.
ALTER TABLE auth_tokens ADD COLUMN IF NOT EXISTS attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0);
ALTER TABLE auth_tokens DROP CONSTRAINT IF EXISTS auth_tokens_kind_check;
ALTER TABLE auth_tokens ADD CONSTRAINT auth_tokens_kind_check CHECK (kind IN ('verify', 'reset', 'verify_code'));
