-- Venue coordinates for the map (WGS84 decimal degrees). NULL = not placed on the map yet.
ALTER TABLE clubs ADD COLUMN IF NOT EXISTS latitude DOUBLE PRECISION;
ALTER TABLE clubs ADD COLUMN IF NOT EXISTS longitude DOUBLE PRECISION;
