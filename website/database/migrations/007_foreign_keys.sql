-- Referential integrity for sales data: an order, ticket, seat hold, pass reservation or pass
-- entry can only point at an event, ticket type, venue or pass that exists. Venues, events and
-- ticket types are never deleted (admin sync only upserts them), so these never block a write.
-- Not constrained on purpose:
--   pass_reservations.order_id / ticket_code: a cancelled reservation keeps its row after its
--     unused ticket and zero-amount order are removed;
--   passes.plan_id: the plan's terms are copied into the pass, the plan may later be unlisted.
-- Postgres has no ADD CONSTRAINT IF NOT EXISTS, hence the catalogue check.
DO $$
DECLARE
  item RECORD;
BEGIN
  FOR item IN
    SELECT * FROM (VALUES
      ('orders',            'orders_event_fk',             'FOREIGN KEY (event_slug) REFERENCES events (slug)'),
      ('orders',            'orders_ticket_type_fk',       'FOREIGN KEY (event_slug, ticket_type_id) REFERENCES ticket_types (event_slug, id)'),
      ('tickets',           'tickets_event_fk',            'FOREIGN KEY (event_slug) REFERENCES events (slug)'),
      ('tickets',           'tickets_ticket_type_fk',      'FOREIGN KEY (event_slug, ticket_type_id) REFERENCES ticket_types (event_slug, id)'),
      ('checkout_holds',    'holds_ticket_type_fk',        'FOREIGN KEY (event_slug, ticket_type_id) REFERENCES ticket_types (event_slug, id)'),
      ('pass_reservations', 'pass_reservations_event_fk',  'FOREIGN KEY (event_slug) REFERENCES events (slug)'),
      ('pass_entries',      'pass_entries_ticket_fk',      'FOREIGN KEY (ticket_code) REFERENCES tickets (code)'),
      ('pass_entries',      'pass_entries_reservation_fk', 'FOREIGN KEY (reservation_id) REFERENCES pass_reservations (id)'),
      ('pass_entries',      'pass_entries_pass_fk',        'FOREIGN KEY (pass_id) REFERENCES passes (id)'),
      ('pass_entries',      'pass_entries_club_fk',        'FOREIGN KEY (club_slug) REFERENCES clubs (slug)'),
      ('pass_entries',      'pass_entries_event_fk',       'FOREIGN KEY (event_slug) REFERENCES events (slug)')
    ) AS t (tbl, name, definition)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = item.name) THEN
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I %s', item.tbl, item.name, item.definition);
    END IF;
  END LOOP;
END $$;
