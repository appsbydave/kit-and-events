# Architecture

## Stack

| Concern | Choice | Why |
|---|---|---|
| Language | TypeScript (strict) | One language end to end; types catch quantity/state mistakes |
| Web framework | Next.js 16 App Router, React 19 | Server components render live data per request; server actions keep mutations on the server |
| Database | PostgreSQL 15+ (16 used in dev) | Transactions, row locks, GiST exclusion constraints (`btree_gist`) give real double-booking protection |
| DB access | `postgres` (postgres.js) with hand-written SQL | Stock logic is transaction-heavy; plain SQL is explicit and reviewable. No ORM layer to fight |
| Migrations | Plain SQL files in `db/migrations`, run by `scripts/migrate.ts` | Constraints, triggers and exclusion constraints are first-class |
| Auth | Own email/password auth: bcrypt hashes, random session tokens (SHA-256 stored), httpOnly SameSite=Lax cookie | No third-party dependency; works with any Postgres host. Swappable for Supabase Auth/OIDC later |
| Styling | Tailwind CSS 4 with a small token set in `globals.css` | Fast, consistent, print-friendly |
| Tests | Vitest against a real Postgres database | Concurrency and constraint behaviour can't be mocked honestly |

Deployment target: any Node host (Vercel, Render, Fly, a VPS) + any managed Postgres
(Supabase, Neon, RDS). See `DEPLOYMENT.md`.

## Layers (where code goes)

```
src/app/                 UI: pages (server components) + "use server" action files per area
src/components/          Presentational components (ActionForm, Badge, Panel, field groups)
src/lib/                 Pure helpers safe for client and server (UK date formatting)
src/server/
  db.ts                  Connection pool
  auth/                  Sessions, password hashing, login/logout actions, page guards
  permissions.ts         Role → permission matrix (single source of truth)
  action.ts              runAction(): uniform success/failure results for server actions
  errors.ts              DomainError + Postgres error translation
  services/
    inventory.ts         THE inventory transaction service: only code that writes stock_balances,
                         asset state/location and inventory_movements
    availability-core.ts Pure availability maths (peak overlapping demand)
    reservations.ts      Availability per pool, reserve/release, auto-allocate, requirement status
    events.ts            Events, kit/template snapshots, confirm/cancel/duplicate
    locations.ts         Location tree and contents
    catalogue.ts         Products, categories, inventory list
db/migrations/           Schema, constraints, triggers (append-only, no-delete, cycle checks)
scripts/                 migrate, create-user, seed-demo
tests/                   Vitest suites (wipe and migrate TEST_DATABASE_URL)
```

Rules:

1. **Every server action authorises first** (`requirePermission`) and then calls a service.
   Pages use `pageUser(permission)`. Hiding a button is never the only protection.
2. **Stock changes only via `services/inventory.ts`** inside a transaction, always paired with
   a ledger row. Never `UPDATE stock_balances` or `assets.state` anywhere else.
3. **Reservations only via `services/reservations.ts`.** Bulk reservations lock the product row;
   asset reservations rely on the `allocations_asset_no_overlap` exclusion constraint.
4. Retryable stock actions carry an `idempotencyKey` (forms embed a one-time UUID).
5. Edits to shared records use optimistic locking (`version` column) and fail with a "someone
   else changed this" message instead of overwriting.
6. Printing is read-only. No document route may write to the database.
7. Every action returns an explicit success or failure (`ActionForm` shows it). Nothing is shown
   as saved until the server has acknowledged it.
