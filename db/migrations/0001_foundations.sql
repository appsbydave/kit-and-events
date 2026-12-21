-- 0001_foundations.sql
-- Kit & Events: core schema (organisation, users, locations, catalogue, stock,
-- append-only movement ledger, audit log). See docs/DATA_MODEL.md.

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS btree_gist;
CREATE EXTENSION IF NOT EXISTS citext;

-- ---------------------------------------------------------------------------
-- Organisation & settings
-- ---------------------------------------------------------------------------
CREATE TABLE organisations (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name          text NOT NULL,
  app_name      text NOT NULL DEFAULT 'Kit & Events',
  logo_url      text,
  timezone      text NOT NULL DEFAULT 'Europe/London',
  default_turnaround_minutes integer NOT NULL DEFAULT 60 CHECK (default_turnaround_minutes >= 0),
  is_demo       boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- Users, roles, sessions
-- ---------------------------------------------------------------------------
CREATE TYPE user_role AS ENUM ('admin', 'event_manager', 'storekeeper', 'volunteer', 'read_only');

CREATE TABLE users (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organisation_id uuid NOT NULL REFERENCES organisations(id),
  email           citext NOT NULL,
  display_name    text NOT NULL,
  password_hash   text NOT NULL,
  is_active       boolean NOT NULL DEFAULT true,
  last_login_at   timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (email)
);

-- ---------------------------------------------------------------------------
-- Locations (hierarchical). Sites are root locations of type 'site'.
-- ---------------------------------------------------------------------------
CREATE TYPE location_type AS ENUM (
  'site', 'building', 'room', 'cupboard', 'shelf', 'rack', 'container',
  'vehicle', 'area', 'prep_area', 'receiving_area', 'quarantine', 'other'
);

CREATE TABLE locations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organisation_id uuid NOT NULL REFERENCES organisations(id),
  parent_id       uuid REFERENCES locations(id),
  site_id         uuid REFERENCES locations(id), -- root site; NULL only for the site row itself (set by trigger)
  name            text NOT NULL CHECK (length(trim(name)) > 0),
  type            location_type NOT NULL,
  code            text,
  description     text,
  access_instructions text,
  photo_url       text,
  sort_order      integer NOT NULL DEFAULT 0,
  is_archived     boolean NOT NULL DEFAULT false,
  depth           integer NOT NULL DEFAULT 0,
  path_ids        uuid[] NOT NULL DEFAULT '{}',   -- ancestor ids, root first, excluding self
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CHECK ((type = 'site') = (parent_id IS NULL)),
  CHECK (id <> parent_id)
);
CREATE UNIQUE INDEX locations_code_uq ON locations (organisation_id, lower(code)) WHERE code IS NOT NULL;
CREATE INDEX locations_parent_idx ON locations (parent_id);
CREATE INDEX locations_site_idx ON locations (site_id);

-- Maintain site_id/depth/path_ids and prevent cycles.
CREATE OR REPLACE FUNCTION locations_set_path() RETURNS trigger AS $$
DECLARE
  p locations%ROWTYPE;
BEGIN
  IF NEW.parent_id IS NULL THEN
    NEW.site_id := NEW.id;
    NEW.depth := 0;
    NEW.path_ids := '{}';
  ELSE
    SELECT * INTO p FROM locations WHERE id = NEW.parent_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Parent location not found'; END IF;
    IF p.organisation_id <> NEW.organisation_id THEN
      RAISE EXCEPTION 'Parent location belongs to another organisation';
    END IF;
    IF NEW.id = ANY(p.path_ids) OR p.id = NEW.id THEN
      RAISE EXCEPTION 'Location cannot be moved inside itself' USING ERRCODE = 'check_violation';
    END IF;
    NEW.site_id := p.site_id;
    NEW.depth := p.depth + 1;
    NEW.path_ids := p.path_ids || p.id;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER locations_path_trg BEFORE INSERT OR UPDATE OF parent_id ON locations
  FOR EACH ROW EXECUTE FUNCTION locations_set_path();

-- When a location is re-parented, refresh descendants.
CREATE OR REPLACE FUNCTION locations_refresh_children() RETURNS trigger AS $$
BEGIN
  IF NEW.parent_id IS DISTINCT FROM OLD.parent_id THEN
    UPDATE locations SET parent_id = parent_id WHERE parent_id = NEW.id;
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER locations_children_trg AFTER UPDATE OF parent_id ON locations
  FOR EACH ROW EXECUTE FUNCTION locations_refresh_children();

-- Locations are archived, never deleted (history references them).
CREATE OR REPLACE FUNCTION forbid_delete() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% rows cannot be deleted; archive instead', TG_TABLE_NAME
    USING ERRCODE = 'restrict_violation';
END $$ LANGUAGE plpgsql;
CREATE TRIGGER locations_no_delete BEFORE DELETE ON locations FOR EACH ROW EXECUTE FUNCTION forbid_delete();

-- Role grants: site_id NULL = all sites.
CREATE TABLE user_roles (
  id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role      user_role NOT NULL,
  site_id   uuid REFERENCES locations(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (user_id, role, site_id)
);

CREATE TABLE sessions (
  id          text PRIMARY KEY,            -- sha256 of the cookie token
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  user_agent  text
);
CREATE INDEX sessions_user_idx ON sessions (user_id);

-- ---------------------------------------------------------------------------
-- Catalogue
-- ---------------------------------------------------------------------------
CREATE TABLE categories (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organisation_id uuid NOT NULL REFERENCES organisations(id),
  parent_id       uuid REFERENCES categories(id),
  name            text NOT NULL CHECK (length(trim(name)) > 0),
  sort_order      integer NOT NULL DEFAULT 0,
  is_archived     boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (organisation_id, parent_id, name)
);

CREATE TYPE tracking_type AS ENUM ('serialised', 'bulk', 'consumable');

-- A product is a catalogue line ("Shure SM58", "5 m XLR cable").
CREATE TABLE products (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organisation_id uuid NOT NULL REFERENCES organisations(id),
  category_id     uuid REFERENCES categories(id),
  name            text NOT NULL CHECK (length(trim(name)) > 0),
  code            text NOT NULL,                  -- human-readable inventory code
  barcode         text,
  tracking_type   tracking_type NOT NULL,
  unit            text NOT NULL DEFAULT 'each',
  allows_decimal  boolean NOT NULL DEFAULT false, -- only for measured units (m, kg, l)
  description     text,
  manufacturer    text,
  model           text,
  specifications  text,
  handling_instructions text,
  photo_url       text,
  min_stock       numeric(12,3) CHECK (min_stock IS NULL OR min_stock >= 0),
  replacement_value numeric(12,2) CHECK (replacement_value IS NULL OR replacement_value >= 0),
  maintenance_interval_days integer CHECK (maintenance_interval_days IS NULL OR maintenance_interval_days > 0),
  tags            text[] NOT NULL DEFAULT '{}',
  notes           text,
  is_demo         boolean NOT NULL DEFAULT false,
  is_archived     boolean NOT NULL DEFAULT false,
  version         integer NOT NULL DEFAULT 1,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT (tracking_type = 'serialised' AND allows_decimal))
);
CREATE UNIQUE INDEX products_code_uq ON products (organisation_id, lower(code));
CREATE UNIQUE INDEX products_barcode_uq ON products (organisation_id, barcode) WHERE barcode IS NOT NULL;
CREATE INDEX products_category_idx ON products (category_id);
CREATE INDEX products_name_trgm ON products (organisation_id, lower(name));

-- ---------------------------------------------------------------------------
-- Physical state vocabulary (see docs/LIFECYCLE_RULES.md)
-- ---------------------------------------------------------------------------
CREATE TYPE stock_state AS ENUM (
  'stored',               -- serviceable, in storage (correct or incorrect place: compare location with home)
  'picked',               -- picked/staged for an event, not yet dispatched
  'dispatched',           -- in event custody (left the building)
  'in_transit',           -- inter-site transfer underway
  'awaiting_inspection',  -- received back, condition not yet confirmed
  'awaiting_putaway',     -- inspected OK, not yet confirmed in home location
  'quarantined',          -- damaged / faulty / incomplete: not available
  'missing'               -- unaccounted for
);
-- Terminal outcomes (written off, disposed, consumed) remove stock from balances
-- and are recorded only as movements.

CREATE TYPE asset_condition AS ENUM ('good', 'damaged', 'faulty', 'incomplete');

-- Individually tracked assets (serialised products only).
CREATE TABLE assets (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organisation_id uuid NOT NULL REFERENCES organisations(id),
  product_id      uuid NOT NULL REFERENCES products(id),
  asset_code      text NOT NULL,
  serial_number   text,
  barcode         text,
  home_location_id    uuid NOT NULL REFERENCES locations(id),
  current_location_id uuid REFERENCES locations(id),  -- NULL while dispatched / in transit / missing
  custody_event_id    uuid,                            -- FK added in 0002 (events)
  state           stock_state NOT NULL DEFAULT 'stored',
  condition       asset_condition NOT NULL DEFAULT 'good',
  purchase_date   date,
  purchase_value  numeric(12,2) CHECK (purchase_value IS NULL OR purchase_value >= 0),
  ownership       text,
  last_maintenance_on date,
  next_maintenance_due date,
  notes           text,
  is_demo         boolean NOT NULL DEFAULT false,
  retired_at      timestamptz,          -- written off / disposed: no longer stock
  retired_reason  text,
  version         integer NOT NULL DEFAULT 1,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  -- An asset is in exactly one place: a location, or custody (dispatched / transit / missing).
  CHECK (
    (state IN ('stored','picked','awaiting_inspection','awaiting_putaway','quarantined') AND current_location_id IS NOT NULL)
    OR (state IN ('dispatched','in_transit','missing') AND current_location_id IS NULL)
  )
);
CREATE UNIQUE INDEX assets_code_uq ON assets (organisation_id, lower(asset_code));
CREATE UNIQUE INDEX assets_barcode_uq ON assets (organisation_id, barcode) WHERE barcode IS NOT NULL;
CREATE UNIQUE INDEX assets_serial_uq ON assets (product_id, serial_number) WHERE serial_number IS NOT NULL;
CREATE INDEX assets_product_idx ON assets (product_id);
CREATE INDEX assets_home_idx ON assets (home_location_id);
CREATE INDEX assets_current_idx ON assets (current_location_id);

-- Only serialised products may have assets.
CREATE OR REPLACE FUNCTION assets_check_product() RETURNS trigger AS $$
BEGIN
  IF (SELECT tracking_type FROM products WHERE id = NEW.product_id) <> 'serialised' THEN
    RAISE EXCEPTION 'Assets can only belong to serialised products' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER assets_product_trg BEFORE INSERT OR UPDATE OF product_id ON assets
  FOR EACH ROW EXECUTE FUNCTION assets_check_product();
CREATE TRIGGER assets_no_delete BEFORE DELETE ON assets FOR EACH ROW EXECUTE FUNCTION forbid_delete();

-- Bulk & consumable balances.
-- A "pool" is (product, home_location): stock that belongs in that home location.
-- Each balance row says how much of that pool is in a given state, at a given
-- current location (or in an event's custody).
CREATE TABLE stock_balances (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organisation_id     uuid NOT NULL REFERENCES organisations(id),
  product_id          uuid NOT NULL REFERENCES products(id),
  home_location_id    uuid NOT NULL REFERENCES locations(id),
  current_location_id uuid REFERENCES locations(id),
  custody_event_id    uuid,          -- FK added in 0002
  state               stock_state NOT NULL,
  quantity            numeric(12,3) NOT NULL CHECK (quantity >= 0),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (product_id, home_location_id, current_location_id, custody_event_id, state),
  CHECK (
    (state IN ('stored','picked','awaiting_inspection','awaiting_putaway','quarantined') AND current_location_id IS NOT NULL)
    OR (state IN ('dispatched','in_transit','missing') AND current_location_id IS NULL)
  )
);
CREATE INDEX stock_balances_product_idx ON stock_balances (product_id);
CREATE INDEX stock_balances_current_idx ON stock_balances (current_location_id);
CREATE INDEX stock_balances_home_idx ON stock_balances (home_location_id);

CREATE OR REPLACE FUNCTION balances_check_product() RETURNS trigger AS $$
DECLARE t tracking_type; dec boolean;
BEGIN
  SELECT tracking_type, allows_decimal INTO t, dec FROM products WHERE id = NEW.product_id;
  IF t = 'serialised' THEN
    RAISE EXCEPTION 'Serialised products are tracked as assets, not balances' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT dec AND NEW.quantity <> trunc(NEW.quantity) THEN
    RAISE EXCEPTION 'Quantity must be a whole number for this product' USING ERRCODE = 'check_violation';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER stock_balances_product_trg BEFORE INSERT OR UPDATE ON stock_balances
  FOR EACH ROW EXECUTE FUNCTION balances_check_product();

-- ---------------------------------------------------------------------------
-- Append-only inventory movement ledger
-- ---------------------------------------------------------------------------
CREATE TYPE movement_type AS ENUM (
  'intake',            -- new inventory / opening balance
  'correction',        -- audited stock adjustment (+/-)
  'relocate',          -- move within storage (incl. put-away to wrong place, relocation task)
  'home_change',       -- authorised permanent change of home location
  'pick', 'unpick',
  'dispatch',
  'return',            -- received back (awaiting inspection)
  'inspect',           -- condition confirmed (-> awaiting_putaway or quarantined)
  'put_away',          -- confirmed in home location
  'consume',
  'mark_missing', 'found',
  'quarantine', 'release',   -- repair completed / cleared
  'transfer_dispatch', 'transfer_receive',
  'write_off', 'dispose'
);

CREATE TABLE inventory_movements (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organisation_id   uuid NOT NULL REFERENCES organisations(id),
  movement_type     movement_type NOT NULL,
  product_id        uuid NOT NULL REFERENCES products(id),
  asset_id          uuid REFERENCES assets(id),
  quantity          numeric(12,3) NOT NULL CHECK (quantity > 0),
  home_location_id  uuid REFERENCES locations(id),
  from_location_id  uuid REFERENCES locations(id),
  to_location_id    uuid REFERENCES locations(id),
  from_state        stock_state,
  to_state          stock_state,           -- NULL = left stock (consumed / written off / disposed / correction down)
  event_id          uuid,                  -- FK added in 0002
  allocation_id     uuid,                  -- FK added in 0002
  transfer_id       uuid,
  issue_id          uuid,
  reverses_movement_id uuid REFERENCES inventory_movements(id),
  condition         asset_condition,
  reason            text,
  user_id           uuid NOT NULL REFERENCES users(id),
  idempotency_key   text,
  occurred_at       timestamptz NOT NULL DEFAULT now(),
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX inventory_movements_idem_uq ON inventory_movements (organisation_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX inventory_movements_product_idx ON inventory_movements (product_id, occurred_at DESC);
CREATE INDEX inventory_movements_asset_idx ON inventory_movements (asset_id, occurred_at DESC);
CREATE INDEX inventory_movements_event_idx ON inventory_movements (event_id);

CREATE OR REPLACE FUNCTION forbid_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% is append-only; record a compensating entry instead', TG_TABLE_NAME
    USING ERRCODE = 'restrict_violation';
END $$ LANGUAGE plpgsql;
CREATE TRIGGER inventory_movements_append_only BEFORE UPDATE OR DELETE ON inventory_movements
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- ---------------------------------------------------------------------------
-- General audit log (non-stock changes: records, settings, events, permissions)
-- ---------------------------------------------------------------------------
CREATE TABLE audit_log (
  id              bigserial PRIMARY KEY,
  organisation_id uuid NOT NULL REFERENCES organisations(id),
  user_id         uuid REFERENCES users(id),
  entity_type     text NOT NULL,
  entity_id       uuid,
  action          text NOT NULL,
  summary         text,
  changes         jsonb,
  occurred_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_entity_idx ON audit_log (entity_type, entity_id, occurred_at DESC);
CREATE TRIGGER audit_log_append_only BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
