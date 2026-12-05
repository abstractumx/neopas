-- The venue's fee is fixed when the reservation is made (later price or percentage changes
-- do not alter what is owed); the scan copies it into pass_entries.
ALTER TABLE pass_reservations ADD COLUMN IF NOT EXISTS fee_cents INTEGER NOT NULL DEFAULT 0 CHECK (fee_cents >= 0);
ALTER TABLE pass_reservations ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT '';

-- A pass paid while another one was still active. It is recorded (the money was taken) but
-- never becomes the holder's active pass: a human refunds it, then clears or deletes it.
ALTER TABLE passes ADD COLUMN IF NOT EXISTS needs_refund BOOLEAN NOT NULL DEFAULT FALSE;
