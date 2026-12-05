-- A lifetime pass never expires. It is stored with months = 1200 (valid_until a century on), so
-- every "is this pass valid now?" check works unchanged; `lifetime` tells screens to say "for life".
ALTER TABLE pass_plans ADD COLUMN IF NOT EXISTS lifetime BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE passes ADD COLUMN IF NOT EXISTS lifetime BOOLEAN NOT NULL DEFAULT FALSE;
