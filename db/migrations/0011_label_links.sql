-- Short numbers for printed labels. Additive only.
-- A 12 mm label only has room for a small QR code, so it holds <app>/S/<n>
-- instead of a long code. A number is given out the first time a label is
-- printed and always means the same thing afterwards.
CREATE TABLE label_links (
  n               integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  organisation_id uuid NOT NULL REFERENCES organisations(id),
  product_id      uuid UNIQUE REFERENCES products(id),
  asset_id        uuid UNIQUE REFERENCES assets(id),
  location_id     uuid UNIQUE REFERENCES locations(id),
  created_by      uuid REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(product_id, asset_id, location_id) = 1)
);
CREATE INDEX label_links_org_idx ON label_links (organisation_id);
