-- Initial schema. Every statement is idempotent; applied automatically on first use
-- (see backend/db/migrate.ts). Dates are stored as ISO text (YYYY-MM-DD) on purpose:
-- they are venue-local calendar days, compared as strings, never shifted by a timezone.
-- "clubs" holds every venue (clubs and festivals); the name is kept for the sync contract.

CREATE TABLE IF NOT EXISTS clubs (
  slug               TEXT PRIMARY KEY,
  name               TEXT NOT NULL,
  city               TEXT NOT NULL DEFAULT '',
  address            TEXT NOT NULL DEFAULT '',
  genres             TEXT NOT NULL DEFAULT '',
  commission_percent DOUBLE PRECISION NOT NULL CHECK (commission_percent >= 0 AND commission_percent <= 100),
  stripe_account     TEXT,
  type               TEXT NOT NULL DEFAULT 'club' CHECK (type IN ('club', 'festival')),
  country            TEXT NOT NULL DEFAULT '',
  timezone           TEXT NOT NULL DEFAULT 'Europe/Rome',
  currency           TEXT NOT NULL DEFAULT 'eur'
);

CREATE TABLE IF NOT EXISTS events (
  slug        TEXT PRIMARY KEY,
  club_slug   TEXT NOT NULL REFERENCES clubs (slug),
  title       TEXT NOT NULL,
  date        TEXT NOT NULL,              -- first (or only) night, YYYY-MM-DD, venue-local
  end_date    TEXT,                       -- last day of a multi-day festival, NULL = single night
  last_date   TEXT NOT NULL,              -- COALESCE(end_date, date); what "is it over?" queries use
  doors       TEXT NOT NULL DEFAULT '',   -- HH:MM, venue-local
  min_age     INTEGER NOT NULL DEFAULT 18,
  lineup      TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS ticket_types (
  event_slug  TEXT NOT NULL REFERENCES events (slug),
  id          TEXT NOT NULL,
  name        TEXT NOT NULL,
  price_cents INTEGER NOT NULL CHECK (price_cents > 0),  -- minor units of the venue currency
  capacity    INTEGER NOT NULL CHECK (capacity >= 0),
  sold        INTEGER NOT NULL DEFAULT 0,
  position    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (event_slug, id)
);

CREATE TABLE IF NOT EXISTS orders (
  id                TEXT PRIMARY KEY,
  stripe_session_id TEXT NOT NULL UNIQUE,
  email             TEXT NOT NULL DEFAULT '',
  event_slug        TEXT NOT NULL,
  ticket_type_id    TEXT NOT NULL,
  quantity          INTEGER NOT NULL,
  amount_cents      INTEGER NOT NULL,
  currency          TEXT NOT NULL DEFAULT 'eur',
  campaign          TEXT NOT NULL DEFAULT '',
  oversold          BOOLEAN NOT NULL DEFAULT FALSE,
  age_confirmed     BOOLEAN NOT NULL DEFAULT FALSE,
  marketing_opt_in  BOOLEAN NOT NULL DEFAULT FALSE,
  email_sent_at     TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS tickets (
  code           TEXT PRIMARY KEY,
  order_id       TEXT NOT NULL REFERENCES orders (id),
  event_slug     TEXT NOT NULL,
  ticket_type_id TEXT NOT NULL,
  used_at        TIMESTAMPTZ
);

-- Seats reserved by a Stripe Checkout session that has not completed or expired yet.
CREATE TABLE IF NOT EXISTS checkout_holds (
  id                TEXT PRIMARY KEY,
  stripe_session_id TEXT,
  event_slug        TEXT NOT NULL,
  ticket_type_id    TEXT NOT NULL,
  quantity          INTEGER NOT NULL,
  expires_at        TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS rate_limits (
  key          TEXT PRIMARY KEY,
  window_start TIMESTAMPTZ NOT NULL,
  count        INTEGER NOT NULL
);

-- Listing: keyset pagination on (date, slug), "not over yet" on last_date, venue filters.
CREATE INDEX IF NOT EXISTS events_date_slug_idx ON events (date, slug);
CREATE INDEX IF NOT EXISTS events_last_date_idx ON events (last_date);
CREATE INDEX IF NOT EXISTS events_club_idx ON events (club_slug);
CREATE INDEX IF NOT EXISTS clubs_type_idx ON clubs (type);
CREATE INDEX IF NOT EXISTS clubs_country_city_idx ON clubs (country, lower(city));
CREATE INDEX IF NOT EXISTS orders_event_idx ON orders (event_slug);
CREATE INDEX IF NOT EXISTS tickets_order_idx ON tickets (order_id);
CREATE INDEX IF NOT EXISTS tickets_event_idx ON tickets (event_slug);
CREATE INDEX IF NOT EXISTS holds_type_idx ON checkout_holds (event_slug, ticket_type_id, expires_at);
CREATE INDEX IF NOT EXISTS holds_session_idx ON checkout_holds (stripe_session_id);
