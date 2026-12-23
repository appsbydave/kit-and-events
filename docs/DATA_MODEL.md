# Data model

Authoritative definition: `db/migrations/*.sql`. All tables carry `organisation_id` (directly or via
their parent) and every service query filters on it. UUID primary keys; `timestamptz` everywhere.

```mermaid
erDiagram
  organisations ||--o{ users : has
  organisations ||--o{ locations : has
  users ||--o{ user_roles : granted
  locations ||--o{ user_roles : "site scope"
  users ||--o{ sessions : has
  locations ||--o{ locations : parent
  categories ||--o{ categories : parent
  categories ||--o{ products : groups
  products ||--o{ assets : "serialised units"
  locations ||--o{ assets : "home / current"
  products ||--o{ stock_balances : "bulk qty"
  locations ||--o{ stock_balances : "pool home / current"
  products ||--o{ inventory_movements : ledger
  assets ||--o{ inventory_movements : ledger
  events ||--o{ inventory_movements : "context"
  allocations ||--o{ inventory_movements : "context"
  kits ||--o{ kit_components : contains
  kit_components }o--|| products : "product or"
  kit_components }o--o| kits : "child kit"
  kit_components ||--o{ kit_component_substitutes : allows
  products ||--o{ product_accessories : suggests
  event_templates ||--o{ event_template_items : contains
  event_template_items }o--o| kits : uses
  event_series ||--o{ events : occurrences
  events ||--o{ event_requirements : "snapshot needs"
  events ||--o{ allocations : reserves
  allocations }o--o| assets : "specific asset"
  allocations }o--|| locations : "pool home"
  events ||--o{ event_team : staffed
  organisations ||--o{ audit_log : records
```

## Key tables

| Table | Purpose | Notable constraints |
|---|---|---|
| `locations` | Hierarchy (site → … → container). `site_id`, `depth`, `path_ids` kept by trigger | Sites are roots; cycle prevention; delete forbidden (archive) |
| `user_roles` | Role grants, optional `site_id` scope | unique (user, role, site) |
| `products` | Catalogue line; `tracking_type` serialised/bulk/consumable | unique code per org; serialised can't allow decimals |
| `assets` | One row per individually tracked unit | state ↔ location CHECK (in one place only); only serialised products; no delete |
| `stock_balances` | Bulk quantities per pool + place + state | `quantity ≥ 0`; whole numbers unless `allows_decimal`; unique per place/state |
| `inventory_movements` | Append-only ledger | UPDATE/DELETE blocked by trigger; unique idempotency key |
| `audit_log` | Non-stock changes (records, events, reservations) | append-only |
| `events` | One per occurrence; timeline; `period` generated | prep ≤ start < end ≤ return; GiST index on period; no delete |
| `event_requirements` | Snapshot of needs, with source kit/template label | qty > 0 |
| `allocations` | Reservations + progress counters | counter CHECKs; GiST exclusion for assets; no delete |
| `kits`, `kit_components` | Virtual kits; nested with cycle trigger | product xor child kit |
| `built_in_stock` | Stock pools installed where they are kept; view `event_built_in` gives what is in place for each event | unique (product, location) |
| `event_extras` | One-off items for one event, not equipment; view `event_extra_progress` gives allocation-shaped counts | whole qty > 0; a location or free text, never both |
| `label_links` | Short number printed in a small label's QR code (`<app>/S/<n>`), given out on first print | exactly one of product, asset, location; unique each |
| `event_templates`, `event_template_items` | Templates of kits/products | product xor kit |

Archiving strategy: locations, products, kits, templates have `is_archived`; assets use
`retired_at` (write-off/disposal) and are never deleted; events are cancelled/closed, never deleted.
