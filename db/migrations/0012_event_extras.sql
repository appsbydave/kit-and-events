-- One-off items for a single event (a box of gospels, benches, flowers).
-- They are not equipment: no product, no stock, no availability. Additive only.
CREATE TABLE event_extras (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organisation_id uuid NOT NULL REFERENCES organisations(id),
  event_id        uuid NOT NULL REFERENCES events(id),
  name            text NOT NULL CHECK (btrim(name) <> ''),
  quantity        integer NOT NULL DEFAULT 1 CHECK (quantity > 0),
  -- Where to collect it from: one of our own locations, or anywhere else in words. Never both.
  location_id     uuid REFERENCES locations(id),
  location_text   text,
  -- needed -> picked -> sent -> back, used (not expected back) or missing (-> back)
  status          text NOT NULL DEFAULT 'needed' CHECK (status IN ('needed','picked','sent','back','used','missing')),
  created_by      uuid REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (location_id IS NULL OR location_text IS NULL)
);
CREATE INDEX event_extras_event_idx ON event_extras (event_id);

-- The same items as step-by-step counts, shaped like allocations, so progress
-- queries can add the two together.
CREATE VIEW event_extra_progress AS
SELECT id, organisation_id, event_id, status, quantity,
  CASE WHEN status <> 'needed' THEN quantity ELSE 0 END AS qty_picked,
  CASE WHEN status NOT IN ('needed','picked') THEN quantity ELSE 0 END AS qty_dispatched,
  CASE WHEN status = 'back' THEN quantity ELSE 0 END AS qty_returned,
  CASE WHEN status = 'used' THEN quantity ELSE 0 END AS qty_consumed,
  CASE WHEN status = 'missing' THEN quantity ELSE 0 END AS qty_missing
FROM event_extras;
