-- The catalogue is festivals and club nights only: listings go back to 'club' or 'festival'
-- (010 had briefly allowed 'concert'; no concert listing was ever stored).
DELETE FROM discover_listings WHERE type NOT IN ('club', 'festival');
ALTER TABLE discover_listings DROP CONSTRAINT IF EXISTS discover_listings_type_check;
ALTER TABLE discover_listings ADD CONSTRAINT discover_listings_type_check CHECK (type IN ('club', 'festival'));
