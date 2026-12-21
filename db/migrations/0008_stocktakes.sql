-- Phase 4: stocktakes. A stocktake snapshots what is expected on the shelves
-- in a location (and everything inside it), optionally for one category.
-- Counts never change stock by themselves: an authorised person reconciles
-- each discrepancy with a note, which writes audited movements.

CREATE TYPE stocktake_status AS ENUM ('counting', 'submitted', 'reconciled', 'cancelled');
CREATE SEQUENCE stocktake_reference_seq;

CREATE TABLE stocktakes (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organisation_id uuid NOT NULL REFERENCES organisations(id),
  reference       text NOT NULL,
  location_id     uuid NOT NULL REFERENCES locations(id),
  category_id     uuid REFERENCES categories(id),
  status          stocktake_status NOT NULL DEFAULT 'counting',
  notes           text,
  started_by      uuid NOT NULL REFERENCES users(id),
  started_at      timestamptz NOT NULL DEFAULT now(),
  submitted_by    uuid REFERENCES users(id),
  submitted_at    timestamptz,
  reconciled_by   uuid REFERENCES users(id),
  reconciled_at   timestamptz,
  version         integer NOT NULL DEFAULT 1,
  UNIQUE (organisation_id, reference)
);

CREATE TABLE stocktake_lines (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  stocktake_id     uuid NOT NULL REFERENCES stocktakes(id),
  product_id       uuid NOT NULL REFERENCES products(id),
  asset_id         uuid REFERENCES assets(id),
  home_location_id uuid NOT NULL REFERENCES locations(id),
  location_id      uuid NOT NULL REFERENCES locations(id),   -- where it should be / was found
  expected         numeric(12,3) NOT NULL CHECK (expected >= 0),
  counted          numeric(12,3) CHECK (counted >= 0),
  counted_by       uuid REFERENCES users(id),
  counted_at       timestamptz,
  note             text,
  added_during_count boolean NOT NULL DEFAULT false,
  outcome          text CHECK (outcome IN ('matched', 'adjusted', 'marked_missing', 'accepted_no_change')),
  outcome_note     text,
  UNIQUE NULLS NOT DISTINCT (stocktake_id, product_id, asset_id, home_location_id, location_id)
);
CREATE INDEX stocktake_lines_idx ON stocktake_lines (stocktake_id);
