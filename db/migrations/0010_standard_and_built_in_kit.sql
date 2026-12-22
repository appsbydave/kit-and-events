-- Standard kits and built-in kit. Additive only.

-- A standard kit is offered as a one-tap button on every event's kit list.
-- venue_site_id / source_site_id: where it is normally used, and where it is
-- normally kept. They fill in the event's own blanks when the kit is added.
ALTER TABLE kits
  ADD COLUMN is_standard    boolean NOT NULL DEFAULT false,
  ADD COLUMN venue_site_id  uuid REFERENCES locations(id),
  ADD COLUMN source_site_id uuid REFERENCES locations(id);

-- Which of our own sites an event is held at. events.site_id is where kit is
-- collected from, which can be somewhere else (for example the van).
ALTER TABLE events ADD COLUMN venue_site_id uuid REFERENCES locations(id);
CREATE INDEX events_venue_site_idx ON events (venue_site_id) WHERE venue_site_id IS NOT NULL;

-- Stock that is installed where it is kept. One row per pool (product + home location).
CREATE TABLE built_in_stock (
  product_id  uuid NOT NULL REFERENCES products(id),
  location_id uuid NOT NULL REFERENCES locations(id),
  created_by  uuid REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (product_id, location_id)
);
CREATE INDEX built_in_stock_location_idx ON built_in_stock (location_id);

-- Kit already in place for each event, worked out live from its venue.
--   quantity    = working and where it belongs, less any of it this event has
--                 reserved but not picked (so nothing is counted twice)
--   unavailable = installed there on paper, but damaged, missing or moved
CREATE VIEW event_built_in AS
SELECT e.id AS event_id, b.product_id,
       greatest(0, sum(u.in_place - u.reserved)) AS quantity,
       sum(u.owned - u.in_place) AS unavailable
FROM events e
JOIN locations l ON l.site_id = e.venue_site_id
JOIN built_in_stock b ON b.location_id = l.id
CROSS JOIN LATERAL (
  SELECT coalesce(sum(s.qty), 0) AS owned,
         coalesce(sum(s.qty) FILTER (WHERE s.state = 'stored' AND s.current_location_id = l.id), 0) AS in_place,
         coalesce((SELECT sum(a.quantity - a.qty_picked) FROM allocations a
                   WHERE a.event_id = e.id AND a.product_id = b.product_id AND a.pool_location_id = l.id AND a.status <> 'released'), 0) AS reserved
  FROM (
    SELECT quantity AS qty, state::text AS state, current_location_id FROM stock_balances
      WHERE product_id = b.product_id AND home_location_id = l.id
    UNION ALL
    SELECT 1, state::text, current_location_id FROM assets
      WHERE product_id = b.product_id AND home_location_id = l.id AND retired_at IS NULL
  ) s
) u
GROUP BY e.id, b.product_id;
