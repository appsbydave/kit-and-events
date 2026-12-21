-- 0002_events_kits_reservations.sql
-- Events (each occurrence is its own row), recurring series, kits, event
-- templates, requirement snapshots and the reservation/allocation engine.

-- ---------------------------------------------------------------------------
-- Events
-- ---------------------------------------------------------------------------
CREATE TYPE event_status AS ENUM (
  'draft', 'requirements_ready', 'confirmed', 'preparing', 'ready_for_dispatch',
  'dispatched', 'returning', 'reconciliation', 'closed', 'cancelled'
);

CREATE TABLE event_series (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organisation_id uuid NOT NULL REFERENCES organisations(id),
  name            text NOT NULL,
  -- Simple recurrence rule: { "freq": "weekly"|"fortnightly"|"monthly"|"custom", "interval": n,
  --   "byDay": [...], "until": "YYYY-MM-DD", "count": n }
  rule            jsonb NOT NULL,
  created_by      uuid REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE events (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organisation_id uuid NOT NULL REFERENCES organisations(id),
  reference       text NOT NULL,                     -- human-readable e.g. EV-000123
  series_id       uuid REFERENCES event_series(id),
  series_index    integer,
  name            text NOT NULL CHECK (length(trim(name)) > 0),
  event_type      text,
  description     text,
  site_id         uuid REFERENCES locations(id),     -- preferred source site
  venue           text,
  department      text,
  organiser_id    uuid REFERENCES users(id),
  leader_name     text,
  status          event_status NOT NULL DEFAULT 'draft',
  -- Operational timeline (all timestamptz; UI shows Europe/London)
  prep_start      timestamptz NOT NULL,   -- equipment reserved from here
  dispatch_at     timestamptz,
  start_at        timestamptz NOT NULL,
  end_at          timestamptz NOT NULL,
  return_due      timestamptz NOT NULL,
  turnaround_minutes integer NOT NULL DEFAULT 60 CHECK (turnaround_minutes >= 0),
  -- Reservation window = [prep_start, return_due + turnaround). Maintained by trigger.
  reserve_until   timestamptz NOT NULL,
  period          tstzrange GENERATED ALWAYS AS (tstzrange(prep_start, reserve_until, '[)')) STORED,
  notes           text,
  access_instructions text,
  shortage_acknowledged_by uuid REFERENCES users(id),
  shortage_acknowledged_at timestamptz,
  shortage_acknowledgement text,
  closed_with_exception text,
  duplicated_from_id uuid REFERENCES events(id),
  is_demo         boolean NOT NULL DEFAULT false,
  version         integer NOT NULL DEFAULT 1,
  created_by      uuid REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (prep_start <= start_at),
  CHECK (start_at < end_at),
  CHECK (end_at <= return_due),
  CHECK (dispatch_at IS NULL OR (dispatch_at >= prep_start AND dispatch_at <= start_at)),
  UNIQUE (organisation_id, reference)
);
CREATE INDEX events_period_idx ON events USING gist (period);
CREATE INDEX events_start_idx ON events (organisation_id, start_at);
CREATE INDEX events_series_idx ON events (series_id);

CREATE OR REPLACE FUNCTION events_set_reserve_until() RETURNS trigger AS $$
BEGIN
  NEW.reserve_until := NEW.return_due + make_interval(mins => NEW.turnaround_minutes);
  NEW.updated_at := now();
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER events_reserve_until_trg BEFORE INSERT OR UPDATE ON events
  FOR EACH ROW EXECUTE FUNCTION events_set_reserve_until();
CREATE TRIGGER events_no_delete BEFORE DELETE ON events FOR EACH ROW EXECUTE FUNCTION forbid_delete();

CREATE SEQUENCE event_reference_seq START 1;

CREATE TABLE event_team (
  event_id  uuid NOT NULL REFERENCES events(id),
  user_id   uuid NOT NULL REFERENCES users(id),
  role_note text,
  PRIMARY KEY (event_id, user_id)
);

ALTER TABLE assets ADD CONSTRAINT assets_custody_event_fk FOREIGN KEY (custody_event_id) REFERENCES events(id);
ALTER TABLE stock_balances ADD CONSTRAINT stock_balances_custody_event_fk FOREIGN KEY (custody_event_id) REFERENCES events(id);
ALTER TABLE inventory_movements ADD CONSTRAINT inventory_movements_event_fk FOREIGN KEY (event_id) REFERENCES events(id);

-- ---------------------------------------------------------------------------
-- Kits (virtual recipes) and accessories
-- ---------------------------------------------------------------------------
CREATE TABLE kits (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organisation_id uuid NOT NULL REFERENCES organisations(id),
  name            text NOT NULL CHECK (length(trim(name)) > 0),
  code            text,
  description     text,
  handling_instructions text,
  is_demo         boolean NOT NULL DEFAULT false,
  is_archived     boolean NOT NULL DEFAULT false,
  version         integer NOT NULL DEFAULT 1,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX kits_name_uq ON kits (organisation_id, lower(name)) WHERE NOT is_archived;

CREATE TABLE kit_components (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kit_id        uuid NOT NULL REFERENCES kits(id) ON DELETE CASCADE,
  product_id    uuid REFERENCES products(id),
  child_kit_id  uuid REFERENCES kits(id),
  quantity      numeric(12,3) NOT NULL CHECK (quantity > 0),
  is_optional   boolean NOT NULL DEFAULT false,
  notes         text,
  sort_order    integer NOT NULL DEFAULT 0,
  CHECK ((product_id IS NULL) <> (child_kit_id IS NULL)),
  CHECK (child_kit_id IS NULL OR child_kit_id <> kit_id)
);
CREATE INDEX kit_components_kit_idx ON kit_components (kit_id);

-- Prevent nested-kit cycles.
CREATE OR REPLACE FUNCTION kit_components_no_cycle() RETURNS trigger AS $$
BEGIN
  IF NEW.child_kit_id IS NULL THEN RETURN NEW; END IF;
  IF EXISTS (
    WITH RECURSIVE descendants(kit_id) AS (
      SELECT NEW.child_kit_id
      UNION
      SELECT kc.child_kit_id FROM kit_components kc JOIN descendants d ON kc.kit_id = d.kit_id
      WHERE kc.child_kit_id IS NOT NULL
    ) SELECT 1 FROM descendants WHERE kit_id = NEW.kit_id
  ) THEN
    RAISE EXCEPTION 'Adding this kit would create a loop of kits inside each other' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER kit_components_cycle_trg BEFORE INSERT OR UPDATE ON kit_components
  FOR EACH ROW EXECUTE FUNCTION kit_components_no_cycle();

CREATE TABLE kit_component_substitutes (
  component_id  uuid NOT NULL REFERENCES kit_components(id) ON DELETE CASCADE,
  product_id    uuid NOT NULL REFERENCES products(id),
  PRIMARY KEY (component_id, product_id)
);

CREATE TYPE accessory_mode AS ENUM ('auto', 'suggest', 'optional');
CREATE TABLE product_accessories (
  product_id    uuid NOT NULL REFERENCES products(id),
  accessory_id  uuid NOT NULL REFERENCES products(id),
  quantity      numeric(12,3) NOT NULL DEFAULT 1 CHECK (quantity > 0),
  mode          accessory_mode NOT NULL DEFAULT 'suggest',
  PRIMARY KEY (product_id, accessory_id),
  CHECK (product_id <> accessory_id)
);

-- ---------------------------------------------------------------------------
-- Event templates
-- ---------------------------------------------------------------------------
CREATE TABLE event_templates (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organisation_id uuid NOT NULL REFERENCES organisations(id),
  name            text NOT NULL CHECK (length(trim(name)) > 0),
  event_type      text,
  description     text,
  default_duration_minutes integer,
  default_prep_minutes integer NOT NULL DEFAULT 0,
  default_return_minutes integer NOT NULL DEFAULT 0,
  is_demo         boolean NOT NULL DEFAULT false,
  is_archived     boolean NOT NULL DEFAULT false,
  version         integer NOT NULL DEFAULT 1,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE event_template_items (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  template_id   uuid NOT NULL REFERENCES event_templates(id) ON DELETE CASCADE,
  product_id    uuid REFERENCES products(id),
  kit_id        uuid REFERENCES kits(id),
  quantity      numeric(12,3) NOT NULL CHECK (quantity > 0),
  notes         text,
  sort_order    integer NOT NULL DEFAULT 0,
  CHECK ((product_id IS NULL) <> (kit_id IS NULL))
);

-- ---------------------------------------------------------------------------
-- Event requirements: a SNAPSHOT of what is needed. One row per product per
-- source (direct line, or a particular kit/template application). Total demand
-- for a product = SUM over its rows.
-- ---------------------------------------------------------------------------
CREATE TYPE requirement_source AS ENUM ('direct', 'kit', 'template', 'accessory', 'copied');

CREATE TABLE event_requirements (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id        uuid NOT NULL REFERENCES events(id),
  product_id      uuid NOT NULL REFERENCES products(id),
  quantity        numeric(12,3) NOT NULL CHECK (quantity > 0),
  source          requirement_source NOT NULL DEFAULT 'direct',
  source_kit_id   uuid REFERENCES kits(id),
  source_template_id uuid REFERENCES event_templates(id),
  source_label    text,           -- e.g. "Small PA System ×2" — preserved even if kit is renamed
  application_id  uuid,           -- groups rows added by one kit/template application
  is_optional     boolean NOT NULL DEFAULT false,
  notes           text,
  created_by      uuid REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX event_requirements_event_idx ON event_requirements (event_id, product_id);

-- ---------------------------------------------------------------------------
-- Allocations / reservations
-- One row reserves either a specific asset (serialised) or a quantity from a
-- stock pool (product + home location) for an event's reservation period.
-- Progress counters live on the allocation and are only changed by the
-- inventory service, in the same transaction as the matching ledger entry.
-- ---------------------------------------------------------------------------
CREATE TYPE allocation_status AS ENUM ('provisional', 'confirmed', 'released');

CREATE TABLE allocations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organisation_id uuid NOT NULL REFERENCES organisations(id),
  event_id        uuid NOT NULL REFERENCES events(id),
  product_id      uuid NOT NULL REFERENCES products(id),
  asset_id        uuid REFERENCES assets(id),
  pool_location_id uuid NOT NULL REFERENCES locations(id),  -- home location of the stock pool / asset
  quantity        numeric(12,3) NOT NULL CHECK (quantity > 0),
  status          allocation_status NOT NULL DEFAULT 'confirmed',
  period          tstzrange NOT NULL,          -- copied from event; kept in sync by service
  expires_at      timestamptz,                 -- for provisional holds
  qty_picked      numeric(12,3) NOT NULL DEFAULT 0,
  qty_dispatched  numeric(12,3) NOT NULL DEFAULT 0,
  qty_returned    numeric(12,3) NOT NULL DEFAULT 0,  -- received back (any condition)
  qty_put_away    numeric(12,3) NOT NULL DEFAULT 0,  -- confirmed in home location
  qty_consumed    numeric(12,3) NOT NULL DEFAULT 0,
  qty_missing     numeric(12,3) NOT NULL DEFAULT 0,
  qty_damaged     numeric(12,3) NOT NULL DEFAULT 0,
  pick_state      text CHECK (pick_state IN ('staged','prep_area','packed','awaiting_dispatch')),
  created_by      uuid REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  version         integer NOT NULL DEFAULT 1,
  CHECK (asset_id IS NULL OR quantity = 1),
  CHECK (qty_picked >= 0 AND qty_picked <= quantity),
  CHECK (qty_dispatched >= 0 AND qty_dispatched <= qty_picked),
  CHECK (qty_returned >= 0 AND qty_consumed >= 0 AND qty_missing >= 0),
  CHECK (qty_returned + qty_consumed + qty_missing <= qty_dispatched),
  CHECK (qty_put_away >= 0 AND qty_put_away <= qty_returned),
  CHECK (qty_damaged >= 0 AND qty_damaged <= qty_returned),
  -- DB-level double-booking prevention for individual assets.
  CONSTRAINT allocations_asset_no_overlap EXCLUDE USING gist (
    asset_id WITH =, period WITH &&
  ) WHERE (asset_id IS NOT NULL AND status <> 'released')
);
CREATE INDEX allocations_event_idx ON allocations (event_id);
CREATE INDEX allocations_pool_period_idx ON allocations USING gist (product_id, pool_location_id, period)
  WHERE status <> 'released';

ALTER TABLE inventory_movements ADD CONSTRAINT inventory_movements_allocation_fk FOREIGN KEY (allocation_id) REFERENCES allocations(id);

-- Released allocations with physical progress can't exist: stock that left must come back.
ALTER TABLE allocations ADD CONSTRAINT allocations_release_only_unpicked
  CHECK (status <> 'released' OR qty_picked = 0);
CREATE TRIGGER allocations_no_delete BEFORE DELETE ON allocations FOR EACH ROW EXECUTE FUNCTION forbid_delete();
