-- Early birds (presale) for events, and the optional taste profile of an account.
-- Every statement is idempotent, like the earlier migrations.

-- A ticket type sold during the early-access window, and an optional commission of its own
-- (NULL = the venue's clubs.commission_percent).
ALTER TABLE ticket_types ADD COLUMN IF NOT EXISTS early_bird BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE ticket_types ADD COLUMN IF NOT EXISTS commission_percent DOUBLE PRECISION
  CHECK (commission_percent >= 0 AND commission_percent <= 100);

-- Early access: from early_opens_at only the early-bird list (and pass holders) may buy the
-- early-bird ticket types; from public_sale_at everything is on sale to everyone.
-- Both NULL = no early access. Instants, not venue-local days.
ALTER TABLE events ADD COLUMN IF NOT EXISTS early_opens_at TIMESTAMPTZ;
ALTER TABLE events ADD COLUMN IF NOT EXISTS public_sale_at TIMESTAMPTZ;
ALTER TABLE events DROP CONSTRAINT IF EXISTS events_early_access_check;
ALTER TABLE events ADD CONSTRAINT events_early_access_check CHECK (
  (early_opens_at IS NULL AND public_sale_at IS NULL)
  OR (early_opens_at IS NOT NULL AND public_sale_at IS NOT NULL AND early_opens_at < public_sale_at)
);

-- What the organiser says about the crowd: an age range such as '25-35' and a few words.
ALTER TABLE events ADD COLUMN IF NOT EXISTS audience_age TEXT;
ALTER TABLE events ADD COLUMN IF NOT EXISTS audience_style TEXT;

-- Accounts that asked for early access to an event. Removed with the account or the event.
CREATE TABLE IF NOT EXISTS early_bird_signups (
  event_slug TEXT NOT NULL REFERENCES events (slug) ON DELETE CASCADE,
  user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (event_slug, user_id)
);
CREATE INDEX IF NOT EXISTS early_bird_signups_user_idx ON early_bird_signups (user_id);

-- Taste profile: optional answers kept on the account row, so deleting the account deletes them.
ALTER TABLE users ADD COLUMN IF NOT EXISTS genres TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE users ADD COLUMN IF NOT EXISTS age_group TEXT CHECK (age_group IN ('18-24', '25-34', '35-44', '45+'));
ALTER TABLE users ADD COLUMN IF NOT EXISTS night_types TEXT[] NOT NULL DEFAULT '{}' CHECK (night_types <@ ARRAY['club', 'festival']);
ALTER TABLE users ADD COLUMN IF NOT EXISTS cities TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE users ADD COLUMN IF NOT EXISTS profile_completed_at TIMESTAMPTZ;
