-- Pictures for the mini poster next to each event, and a track by the night's main artist.
-- Images arrive through POST /api/admin/media (tools/pay.py publish uploads the files named in
-- knowledge/) and are stored here, so the site serves them itself at /media/<id> and a visitor's
-- browser never calls a third party to draw a listing. The id is the SHA-256 of the bytes plus
-- the extension: the same picture is stored once and its URL can be cached forever.
CREATE TABLE IF NOT EXISTS media (
  id TEXT PRIMARY KEY CHECK (id ~ '^[0-9a-f]{64}\.(jpg|png|webp)$'),
  content_type TEXT NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp')),
  bytes BYTEA NOT NULL,
  size INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- The venue's photo (supplied by the venue), and an optional picture of the event's own.
ALTER TABLE clubs ADD COLUMN IF NOT EXISTS image TEXT REFERENCES media (id);
ALTER TABLE events ADD COLUMN IF NOT EXISTS image TEXT REFERENCES media (id);
-- https://soundcloud.com/<artist>/<track>: played only after the visitor presses play.
ALTER TABLE events ADD COLUMN IF NOT EXISTS soundcloud_url TEXT;
