-- Phase 4: issues & maintenance.
-- An issue records a problem with equipment (damaged, faulty, incomplete,
-- missing, unsafe, other). When it holds stock out of service, that stock is in
-- state 'quarantined' (or 'missing') and the issue says how much and where.
-- Issues are never deleted; they are resolved (repaired / no fault / written off).

CREATE TYPE issue_kind AS ENUM ('damaged', 'faulty', 'incomplete', 'missing', 'unsafe', 'other');
CREATE TYPE issue_severity AS ENUM ('low', 'medium', 'high', 'unsafe');
CREATE TYPE issue_status AS ENUM ('open', 'in_repair', 'awaiting_parts', 'resolved', 'written_off');

CREATE SEQUENCE issue_reference_seq;

CREATE TABLE issues (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organisation_id   uuid NOT NULL REFERENCES organisations(id),
  reference         text NOT NULL,
  product_id        uuid NOT NULL REFERENCES products(id),
  asset_id          uuid REFERENCES assets(id),
  home_location_id  uuid NOT NULL REFERENCES locations(id),   -- pool / asset home
  quantity          numeric(12,3) NOT NULL CHECK (quantity > 0),
  kind              issue_kind NOT NULL,
  severity          issue_severity NOT NULL DEFAULT 'medium',
  description       text NOT NULL CHECK (length(trim(description)) > 0),
  -- Stock this issue holds out of service: 'quarantined' at stock_location_id, 'missing', or NULL (note only).
  held_state        stock_state CHECK (held_state IS NULL OR held_state IN ('quarantined', 'missing')),
  stock_location_id uuid REFERENCES locations(id),
  event_id          uuid REFERENCES events(id),
  allocation_id     uuid REFERENCES allocations(id),
  reported_by       uuid NOT NULL REFERENCES users(id),
  reported_at       timestamptz NOT NULL DEFAULT now(),
  assigned_to       uuid REFERENCES users(id),
  status            issue_status NOT NULL DEFAULT 'open',
  expected_completion date,
  resolution_notes  text,
  resolved_by       uuid REFERENCES users(id),
  resolved_at       timestamptz,
  idempotency_key   text,
  version           integer NOT NULL DEFAULT 1,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organisation_id, reference),
  CHECK (held_state IS DISTINCT FROM 'quarantined' OR stock_location_id IS NOT NULL),
  CHECK ((status IN ('resolved', 'written_off')) = (resolved_at IS NOT NULL))
);
CREATE UNIQUE INDEX issues_idem_uq ON issues (organisation_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX issues_open_idx ON issues (organisation_id, status) WHERE status NOT IN ('resolved', 'written_off');
CREATE INDEX issues_product_idx ON issues (product_id);
CREATE INDEX issues_asset_idx ON issues (asset_id);
CREATE INDEX issues_event_idx ON issues (event_id);

ALTER TABLE inventory_movements ADD CONSTRAINT inventory_movements_issue_fk FOREIGN KEY (issue_id) REFERENCES issues(id);
