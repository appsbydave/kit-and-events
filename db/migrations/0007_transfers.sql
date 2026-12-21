-- Phase 4: transfers between sites / storage locations.
-- planned → in_transit (left the source) → received (at destination, awaiting put-away) → put_away.
-- Temporary transfers never change the home location; permanent ones change it
-- at put-away with a 'home_change' movement. Cancelling is only possible before dispatch.

CREATE TYPE transfer_status AS ENUM ('planned', 'in_transit', 'received', 'put_away', 'cancelled');
CREATE SEQUENCE transfer_reference_seq;

CREATE TABLE transfers (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organisation_id   uuid NOT NULL REFERENCES organisations(id),
  reference         text NOT NULL,
  product_id        uuid NOT NULL REFERENCES products(id),
  asset_id          uuid REFERENCES assets(id),
  home_location_id  uuid NOT NULL REFERENCES locations(id),   -- pool / asset home when planned
  quantity          numeric(12,3) NOT NULL CHECK (quantity > 0),
  from_location_id  uuid NOT NULL REFERENCES locations(id),
  to_location_id    uuid NOT NULL REFERENCES locations(id),
  put_away_location_id uuid REFERENCES locations(id),
  permanent         boolean NOT NULL DEFAULT false,
  requested_date    date,
  expected_arrival  date,
  responsible_id    uuid REFERENCES users(id),
  status            transfer_status NOT NULL DEFAULT 'planned',
  dispatched_at     timestamptz,
  received_at       timestamptz,
  put_away_at       timestamptz,
  cancelled_at      timestamptz,
  notes             text,
  created_by        uuid NOT NULL REFERENCES users(id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  version           integer NOT NULL DEFAULT 1,
  UNIQUE (organisation_id, reference),
  CHECK (from_location_id <> to_location_id)
);
CREATE INDEX transfers_open_idx ON transfers (organisation_id, status) WHERE status NOT IN ('put_away', 'cancelled');

ALTER TABLE inventory_movements ADD CONSTRAINT inventory_movements_transfer_fk FOREIGN KEY (transfer_id) REFERENCES transfers(id);
