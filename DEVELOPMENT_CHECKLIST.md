# Kit & Events: development checklist

**Read this first in every new conversation.** It is the single source of truth for
what is built, what is next, and what was deliberately deferred. Continue the
existing system; never restart from scratch. The product specification is Dave's
"Master Software Development Prompt" (posted 21/12/2026 in the Claude project thread that
started this repo). Its phases (section 19) and acceptance tests (section 18) are mirrored below.

Status key: `[x]` done and tested · `[~]` partly done (see note) · `[ ]` not started

Last updated: 2026-12-21 (phase 2 kits & templates UI; real St Mungo's inventory loaded on the preview)

---

## How to resume

1. `npm install`, start Postgres 15+, copy `.env.example` to `.env`.
2. `npm run db:migrate` then (optional) `npm run db:seed-demo`.
3. `npm test` must pass before and after your change (uses `TEST_DATABASE_URL`, which is wiped).
4. `npm run typecheck && npm run lint && npm run build`.
5. Pick the first unchecked item in the lowest phase below. Update this file in the same PR.
6. Read `docs/ARCHITECTURE.md` (rules for where code goes) and `docs/LIFECYCLE_RULES.md`
   (stock states and invariants) before touching stock logic.

---

## Phase 0: planning and technical decisions

- [x] Inspect existing project (none existed; new repo `appsbydave/kit-and-events`)
- [x] Stack chosen and documented (`docs/ARCHITECTURE.md`, `docs/DECISIONS.md`)
- [x] Core data model and ERD (`docs/DATA_MODEL.md`)
- [x] Equipment lifecycle and availability rules (`docs/LIFECYCLE_RULES.md`)
- [x] This checklist

## Phase 1: inventory foundations

- [x] Project structure (Next.js 16 App Router, TypeScript, Tailwind 4, postgres.js)
- [x] SQL migrations + migrator (`db/migrations`, `npm run db:migrate`)
- [x] Authentication: email/password, bcrypt, DB sessions, httpOnly cookie, login throttle
- [x] Roles and server-side permission matrix, site-scoped grants (`src/server/permissions.ts`)
- [~] User management: CLI `npm run user:create` only. **TODO:** admin UI for users/roles (Settings)
- [x] Hierarchical locations: create/edit/archive, tree with expand/collapse, search, breadcrumbs, contents view, cycle prevention, no deletion
- [ ] Location photo upload, QR code per location (phase 4 labels)
- [x] Categories and subcategories (create; **TODO:** rename/archive UI)
- [x] Products: serialised / bulk / consumable, create/edit with optimistic locking, financial fields restricted
- [x] Individual assets (register, home vs current location, condition, state)
- [x] Bulk stock pools per home location; whole-number enforcement; decimals only for measured units
- [x] Append-only movement ledger, idempotency keys, audit log
- [x] Stock intake, audited corrections (reason required), relocation within storage
- [ ] Write-off / disposal / home-location change UI (service exists for movements; add `writeOff`, `changeHome`)
- [ ] Bulk select + safe bulk edit on inventory table; grid view; configurable columns
- [x] Inventory list with search (name, code, asset tag, serial, barcode), site/category/type/status filters
- [x] Equipment detail: pools, assets, where-now, upcoming bookings, kits, history, actions
- [x] Dashboard tiles calculated live from the database
- [x] Global search (equipment, asset tags, locations, events, kits)
- [x] Optional, clearly labelled demo organisation (`npm run db:seed-demo`)
- [x] Responsive shell: desktop sidebar, mobile bottom tabs, skip link, focus styles

## Phase 2: events and reservations

- [x] Event create/edit (UK time entry, BST-safe), full operational timeline, stale-edit protection
- [x] Reservation window = prep start → return due + turnaround (half-open interval)
- [x] Event list / agenda view with status, site, date and text filters; overdue filter
- [ ] Month and week calendar views showing prep/collection/return deadlines
- [x] Event duplication (copies details + requirements only; never allocations/history)
- [ ] Recurring series (weekly/fortnightly/monthly/custom), edit one / this-and-future / series. Table `event_series` exists; no UI/service yet
- [x] Kits: recipes, nested kits with cycle prevention, optional components (DB + service)
- [x] Kits & Templates UI: create/edit/copy/archive kits, nested kits, optional lines, reorder, substitutes, "how many can I make?" per site; templates with default timings; create event from template
- [x] Product accessories UI (always add / suggest / optional extra); suggested accessories offered on the event kit list
- [x] Apply kit ×N, apply template, add item, remove line; template snapshot semantics
- [x] Auto accessories (`mode = auto`) added with item; suggest/optional shown as one-click suggestions
- [ ] Copy kit list from another event; save kit list as template
- [ ] Approved substitutes offered on shortages (table exists)
- [x] Consolidated requirement status (required / reserved / short, with sources)
- [x] Availability engine: peak overlapping demand per pool; capacity excludes quarantined/missing
- [x] Serialised double-booking blocked by GiST exclusion constraint
- [x] Concurrency: product row lock for bulk; constraint for assets (tested with two connection pools)
- [x] Auto-allocate from preferred site; alternatives shown; cross-site reservation needs explicit tick
- [x] Confirm: refuses with shortages unless authorised acknowledgement (kept visible)
- [x] Cancel: releases unpicked allocations; picked/dispatched stay outstanding
- [x] Date change revalidates all reservations (rejects clashes)
- [ ] Provisional reservations with expiry (column exists; no expiry job/UI)
- [ ] Draft events: indicative availability per line without reserving (currently shown only for short lines)
- [ ] Revalidate future reservations when an item is quarantined/written off (flag events at risk)
- [ ] "At risk" flag on future bookings when stock is overdue/awaiting put-away

## Users and roles (pulled forward from Phase 4 at Dave's request)

- [x] Settings → Users: add users with one or more roles (optionally site-limited), any number of administrators
- [x] Edit name/email/roles, deactivate/reactivate (sessions ended), admin password reset; last active admin protected
- [x] Temporary passwords must be changed at first sign-in (My account page); password change signs out other devices
- [x] Tests: `tests/users.test.ts`, browser check `node tests/e2e/users.mjs`

## Phase 3: equipment operations (core lifecycle). **Next up.**

- [ ] Kit list document (A4 print)
- [ ] Pick list generation grouped Site → Building → Room → Cupboard → Shelf → Container (`location_route_key`)
- [ ] Shortages listed separately on pick list (never invent a location)
- [ ] Print templates: header (org, logo, event, dates, generated time, revision), repeated headers, checkboxes, no clipping
- [ ] Digital picking (mobile): per-asset tick, quantity entry, full-qty confirm, partial, can't exceed allocation
- [ ] Pick → `pick` movement + allocation.qty_picked; un-pick; pick_state (staged/prep area/packed)
- [ ] Report issue from pick list (missing/damaged) + reallocation
- [ ] Dispatch checklist; partial dispatch; cannot exceed picked; assets → event custody
- [ ] Returns tab: dispatched/returned/outstanding/home location; receive to receiving location
- [ ] Inspection: good → awaiting put-away; damaged/faulty/incomplete → quarantine + issue
- [ ] "Returned to correct location" one-tap put-away (combined receive+inspect+put-away when at home)
- [ ] Wrong-location put-away records actual location + relocation task; home unchanged
- [ ] Consumables: consume on dispatch/return; unused returned; not required back
- [ ] Mark missing; found later
- [ ] Reconciliation summary + close event; authorised documented exception
- [ ] Event status auto-progress hints (never substitute for movements)
- [ ] Operations workspace (today's prep, to pick, ready to dispatch, due back, awaiting inspection/put-away)
- [ ] Global returns workspace (by asset tag)

## Phase 4: extended operations

- [ ] CSV import (templates, preview, mapping, validation, duplicates, explicit create/update, summary)
- [ ] CSV export (inventory, locations, assets, requirements, reservations, balances, movements, outstanding, issues, stocktakes)
- [ ] QR/barcode: label printing, camera scanning, USB/Bluetooth scanner input, location-then-item put-away
- [ ] Inter-site transfers (planned → dispatched → in transit → received → put away)
- [ ] Issues & maintenance module (severity, assignee, repair location, return to service)
- [ ] Stocktakes (by location/category; discrepancies; authorised reconciliation)
- [ ] Reports (availability, by location, shortages, conflicts, overdue, missing, damaged, awaiting put-away, utilisation, movement history, maintenance, low stock, stocktake)
- [ ] Settings: branding (app name, logo), users and roles UI, default turnaround
- [ ] Optional email notifications

## Phase 5: testing, refinement, deployment

- [x] Automated tests (Vitest, real Postgres): spec tests 1, 2, 3, 4, 5, 6, 7, 18 (idempotency part), 20 (pre-dispatch), 21, 23 (matrix + page gates)
- [ ] Spec tests 8–17, 19, 20 (post-dispatch), 22, 24, 25 and the critical end-to-end test
- [x] Browser check for kits `node tests/e2e/kits.mjs` (add nested kit, loop refused, event from template, volunteer read-only)
- [x] Browser smoke test `npm run test:smoke` (headless Chrome via puppeteer-core: login, main pages, confirm refusal, volunteer blocked from manager pages)
- [ ] Full browser E2E suite for the critical workflow once Phase 3 exists
- [ ] Accessibility audit (axe), keyboard-only pass
- [x] Lint, type check, production build clean
- [x] Deployment and backup docs (`docs/DEPLOYMENT.md`)
- [ ] Admin / event manager / volunteer quick-start guides (`docs/guides/`)
- [ ] Rate limiting shared across instances (current login throttle is per-process)

---

## Spec acceptance tests → automated test map

| Spec test | Status | Where |
|---|---|---|
| 1 Multi-site inventory | ✅ | `tests/reservations.test.ts` "Test 1" |
| 2 Kit generation | ✅ | "Tests 2, 3, 6" + `tests/kits.test.ts` (nesting, loops, snapshots) |
| 3 Overlapping requirements | ✅ | same + `tests/availability-core.test.ts` |
| 4 Double-booking prevention | ✅ | "Test 4" |
| 5 Quantity availability | ✅ | "Test 5" + core tests (touching intervals) |
| 6 Shortages | ✅ | "Tests 2, 3, 6" |
| 7 Concurrent booking | ✅ | "Test 7" (bulk and asset) |
| 8–17 Pick → put-away | ⏳ Phase 3 | |
| 18 Duplicate actions | 🟡 intake idempotency only | "Test 1" block |
| 19 Reconciliation | ⏳ Phase 3 | |
| 20 Cancellation | 🟡 before dispatch only | "Test 20/21" |
| 21 Duplication | ✅ | "Test 20/21" |
| 22 Transfers | ⏳ Phase 4 | |
| 23 Permissions | 🟡 matrix + page gates; add action-level tests | `tests/permissions.test.ts` |
| 24 CSV import | ⏳ Phase 4 | |
| 25 Responsive | 🟡 manual screenshots desktop + 390px | |

## Known limitations / honest notes

- No UI yet for picking, dispatch, returns, issues, reports or settings.
  Those nav items show a "not built yet" page rather than fake buttons.
- `autoAllocate` reserves line by line in separate transactions; a mid-way failure leaves
  earlier lines reserved (correct, never over-booked, but not all-or-nothing).
- Login throttle is in-memory per server process.

## Live preview data (kitlist.appsbydave.com)

- Organisation **St Mungo's** (real, not demo): 106 equipment types, 402 units, 49 locations, loaded 21/12/2026
  from Dave's "Overall kit list" spreadsheet (last updated 08/09/2025) as opening-balance intake movements.
  Skipped: Yamaha LS9-32 (marked Sold) and the BHS ceiling LIGHTS row (no quantity).
- Sheet locations that weren't one of Dave's named storage areas became containers under the venue
  (e.g. Balerno High School → Stage flightcase). MC upstairs items went to "Upstairs spares (to sort)". Livingston (LIV)
  kit went to the Van, except the Amp rack and installed speakers (St Margaret's Academy).
- All imported items are quantity-based (bulk); spare eartips are consumable. No serial numbers in the sheet.
- The demo organisation still exists for testing with the demo logins. The Vercel build no longer runs `db:seed-demo`.
