-- Information-only listings may also be concerts. Venues we sell stay 'club' or 'festival'
-- (clubs.type is unchanged): a concert is shown with a link to the official site, never sold.
ALTER TABLE discover_listings DROP CONSTRAINT IF EXISTS discover_listings_type_check;
ALTER TABLE discover_listings ADD CONSTRAINT discover_listings_type_check CHECK (type IN ('club', 'festival', 'concert'));
