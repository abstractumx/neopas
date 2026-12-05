-- "Discover": events the site does NOT sell, listed for information with a link to the
-- official site. Deliberately a table of its own with no relation to clubs, events, ticket
-- types, orders or passes: nothing that sells or reserves can reference a row here.
CREATE TABLE IF NOT EXISTS discover_listings (
  slug         TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  type         TEXT NOT NULL CHECK (type IN ('club', 'festival')),
  city         TEXT NOT NULL DEFAULT '',
  country      TEXT NOT NULL DEFAULT '',
  latitude     DOUBLE PRECISION,
  longitude    DOUBLE PRECISION,
  genres       TEXT NOT NULL DEFAULT '',
  date         TEXT NOT NULL,              -- YYYY-MM-DD
  end_date     TEXT,
  last_date    TEXT NOT NULL,              -- COALESCE(end_date, date)
  official_url TEXT NOT NULL CHECK (official_url LIKE 'https://%'),
  verified_on  TEXT NOT NULL DEFAULT ''    -- YYYY-MM-DD the listing was last checked, or ''
);
CREATE INDEX IF NOT EXISTS discover_date_idx ON discover_listings (date, slug);
CREATE INDEX IF NOT EXISTS discover_last_date_idx ON discover_listings (last_date);
