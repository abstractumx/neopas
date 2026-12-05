-- The owner's Development page (/development): the latest snapshot of where the project stands,
-- built by the agency tools from the repository (python3 tools/devboard.py publish) and sent to
-- POST /api/admin/devboard. One row, replaced whole on every publish. Internal: only that page,
-- behind the owner's passphrase, reads it; nothing public and nothing under /api/v1 does.
CREATE TABLE IF NOT EXISTS dev_board (
  id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  snapshot JSONB NOT NULL,
  published_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
