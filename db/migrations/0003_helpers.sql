-- 0003_helpers.sql: helper functions used by queries and reports.

-- Full breadcrumb "Site → Building → … → Location".
CREATE OR REPLACE FUNCTION location_breadcrumb(loc uuid) RETURNS text AS $$
  SELECT string_agg(a.name, ' → ' ORDER BY a.depth)
  FROM locations l JOIN locations a ON a.id = ANY(l.path_ids || l.id)
  WHERE l.id = loc
$$ LANGUAGE sql STABLE;

-- Sort key giving a walking route: ancestors' sort_order then name at each level.
CREATE OR REPLACE FUNCTION location_route_key(loc uuid) RETURNS text AS $$
  SELECT string_agg(lpad(a.sort_order::text, 6, '0') || ':' || lower(a.name), '/' ORDER BY a.depth)
  FROM locations l JOIN locations a ON a.id = ANY(l.path_ids || l.id)
  WHERE l.id = loc
$$ LANGUAGE sql STABLE;
