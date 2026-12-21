-- Planning Center import. Additive only.
-- The connection's secret is stored encrypted (AES-256-GCM, key from the
-- SETTINGS_ENCRYPTION_KEY environment variable), never in plain text.
ALTER TABLE organisations
  ADD COLUMN pco_app_id        text,
  ADD COLUMN pco_secret_enc    text,
  ADD COLUMN pco_connected_at  timestamptz,
  ADD COLUMN pco_connected_by  uuid REFERENCES users(id);

-- Where an event came from. external_snapshot holds the Planning Center
-- details as last imported, so later changes there can be shown rather than
-- silently applied.
ALTER TABLE events
  ADD COLUMN external_source   text CHECK (external_source IN ('planning_center')),
  ADD COLUMN external_id       text,
  ADD COLUMN external_url      text,
  ADD COLUMN external_snapshot jsonb,
  ADD COLUMN external_synced_at timestamptz,
  ADD CONSTRAINT events_external_pair CHECK ((external_source IS NULL) = (external_id IS NULL));
CREATE UNIQUE INDEX events_external_uniq ON events (organisation_id, external_source, external_id) WHERE external_id IS NOT NULL;
