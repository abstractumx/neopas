-- Global passes: time-limited passes that let a holder reserve entry at venues that accept
-- them. A reservation issues a normal ticket (so the scanner and "My tickets" work) and a
-- scanned pass ticket becomes a fee owed to the venue (pass_entries).

ALTER TABLE clubs ADD COLUMN IF NOT EXISTS pass_accepted BOOLEAN NOT NULL DEFAULT FALSE;
-- The venue's fee per pass entry, as a percentage of the event's pass ticket price.
ALTER TABLE clubs ADD COLUMN IF NOT EXISTS pass_fee_percent DOUBLE PRECISION NOT NULL DEFAULT 0
  CHECK (pass_fee_percent >= 0 AND pass_fee_percent <= 100);

ALTER TABLE events ADD COLUMN IF NOT EXISTS pass_seats INTEGER NOT NULL DEFAULT 0 CHECK (pass_seats >= 0);
ALTER TABLE events ADD COLUMN IF NOT EXISTS pass_ticket_type TEXT;
-- Live reservations (not cancelled). Like ticket_types.sold: never written by admin sync.
ALTER TABLE events ADD COLUMN IF NOT EXISTS pass_reserved INTEGER NOT NULL DEFAULT 0 CHECK (pass_reserved >= 0);

-- One row: whether passes are on sale and in which currency plans are priced.
CREATE TABLE IF NOT EXISTS pass_config (
  id       BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
  enabled  BOOLEAN NOT NULL DEFAULT FALSE,
  currency TEXT NOT NULL DEFAULT 'eur'
);

CREATE TABLE IF NOT EXISTS pass_plans (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  months           INTEGER NOT NULL CHECK (months > 0),
  price_cents      INTEGER CHECK (price_cents > 0),      -- NULL = not priced yet, not purchasable
  events_per_month INTEGER NOT NULL CHECK (events_per_month > 0),
  position         INTEGER NOT NULL DEFAULT 0,
  listed           BOOLEAN NOT NULL DEFAULT TRUE          -- FALSE once a sync no longer includes it
);

-- A bought pass. Plan terms are copied in, so later plan changes never alter a sold pass.
CREATE TABLE IF NOT EXISTS passes (
  id                TEXT PRIMARY KEY,
  user_id           TEXT REFERENCES users (id) ON DELETE SET NULL,
  plan_id           TEXT NOT NULL,
  plan_name         TEXT NOT NULL,
  months            INTEGER NOT NULL,
  events_per_month  INTEGER NOT NULL,
  price_cents       INTEGER NOT NULL,                     -- what was actually paid
  currency          TEXT NOT NULL,
  stripe_session_id TEXT NOT NULL UNIQUE,
  valid_from        TIMESTAMPTZ NOT NULL,
  valid_until       TIMESTAMPTZ NOT NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS passes_user_idx ON passes (user_id, valid_until);

CREATE TABLE IF NOT EXISTS pass_reservations (
  id           TEXT PRIMARY KEY,
  pass_id      TEXT NOT NULL REFERENCES passes (id),
  user_id      TEXT REFERENCES users (id) ON DELETE SET NULL,
  event_slug   TEXT NOT NULL,
  month        TEXT NOT NULL,                             -- YYYY-MM of the event date (venue-local): the cap bucket
  order_id     TEXT NOT NULL,
  ticket_code  TEXT NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL,
  cancelled_at TIMESTAMPTZ
);
-- One live reservation per person and event; also the backstop against a double click.
CREATE UNIQUE INDEX IF NOT EXISTS pass_reservations_live_idx ON pass_reservations (user_id, event_slug) WHERE cancelled_at IS NULL;
CREATE INDEX IF NOT EXISTS pass_reservations_cap_idx ON pass_reservations (pass_id, month) WHERE cancelled_at IS NULL;
CREATE INDEX IF NOT EXISTS pass_reservations_event_idx ON pass_reservations (event_slug);

-- Reservations reuse orders + tickets: an order of kind 'pass' with amount 0 and one ticket.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'ticket' CHECK (kind IN ('ticket', 'pass'));
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS pass_reservation_id TEXT;

-- One row per pass ticket scanned at the door: the fee the platform owes the venue.
CREATE TABLE IF NOT EXISTS pass_entries (
  id             TEXT PRIMARY KEY,
  ticket_code    TEXT NOT NULL UNIQUE,                    -- a ticket can produce one entry, ever
  reservation_id TEXT NOT NULL,
  pass_id        TEXT NOT NULL,
  club_slug      TEXT NOT NULL,
  event_slug     TEXT NOT NULL,
  fee_cents      INTEGER NOT NULL CHECK (fee_cents >= 0), -- minor units of the venue currency
  currency       TEXT NOT NULL,
  scanned_at     TIMESTAMPTZ NOT NULL,
  transferred_at TIMESTAMPTZ,                             -- NULL = still owed
  transfer_id    TEXT
);
CREATE INDEX IF NOT EXISTS pass_entries_unsettled_idx ON pass_entries (club_slug) WHERE transferred_at IS NULL;
CREATE INDEX IF NOT EXISTS pass_entries_event_idx ON pass_entries (event_slug);
