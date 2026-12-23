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
- [x] Roles and server-side permission matrix, site-scoped grants (`src/server/permissions.ts`), enforced on every action (`src/server/auth/site-access.ts`, D-033)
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
- [x] Standard kits (Dave asked 22/12/2026, migration 0010): a kit ticked "Standard kit" is a one-tap button on every event's kit list, and comes off in one tap (releasing what was reserved for it). It can say where it is used and kept, which fills in the event's venue and collection site. Tests: `tests/built-in.test.ts`, browser `tests/e2e/standard-kits.mjs` (reseed first)
- [x] One-off items on an event (Dave asked 23/12/2026): name, how many and where to collect it, for things that aren't normal kit (gospels, benches, flowers). On the Kit List, pick, return and printed lists; never in the inventory (D-032, migration 0012, `src/server/services/extras.ts`, `tests/extras.test.ts`, `tests/e2e/extras.mjs`)
- [x] Scan to pick and return (Dave asked 23/12/2026): a scan box (handheld scanner or camera) on Pick & Dispatch and Returns. A tag picks/returns that item; an equipment/box label picks everything of that kind left, or returns everything of that kind still out (straight to its home shelf). Scanning never sends out: Send out stays one press. Tests: `tests/scan-ops.test.ts`, browser `tests/e2e/scan-pick.mjs` (reseed first)
- [x] Change a kit list line's quantity in place (Dave asked 22/12/2026): − / + saves as you tap; reservations shrink or top up to match, picked kit is never touched. Tests: `tests/quantities.test.ts`, browser `tests/e2e/standard-kits.mjs`
- [x] Built-in kit (Dave asked 22/12/2026): `/kits/built-in` marks what is installed at each venue; events held there ("Held at") include it with nothing to reserve, pick or return, and it is never offered elsewhere (D-029)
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

## Phase 3: equipment operations (core lifecycle). **Done (PR #4), except items marked Phase 4.**

- [x] Kit list document (A4 print): `/events/[id]/print/kit-list`, grouped by kit, Out/Back tick boxes, reserved asset tags
- [x] Pick list grouped by location route (`location_route_key`): `/events/[id]/print/pick-list` and the Pick & Dispatch tab
- [x] Shortages listed separately on pick list (never invent a location); stock not found in store is flagged, not placed
- [x] Print templates: header (org, event, dates, venue, organiser, printed time and by whom), repeated table headers, tick boxes, sign-off line, `@page A4`. Logo and revision number wait for branding settings (Phase 4)
- [x] Digital picking: per-asset Pick, quantity entry defaulting to the full remaining quantity, partial picks, cannot exceed the reservation (DB CHECK + service), bulk "Pick everything left"
- [x] Pick → `pick` movement + allocation.qty_picked; "Put back" (un-pick); optional staging location (prep area, container, vehicle)
- [x] Report issue from pick list ("Problem?" on each line): item goes out of service, reservation shrinks so the event shows the shortage to re-reserve (Phase 4)
- [x] Dispatch: per line and "Send out everything picked"; partial dispatch; cannot exceed picked; stock and assets go into event custody
- [x] Returns tab: still out, awaiting put-away, missing, picked-not-sent, damaged; "All back, good, on their shelves" bulk action
- [x] Inspection on receipt: good → awaiting put-away (or straight to shelf); damaged/faulty/incomplete → quarantined with a required note
- [x] One-tap put-away when returned straight to home (combined receive + inspect + put-away)
- [x] Put-away elsewhere records the real location with a reason; home unchanged; shows on Operations "Stored away from home" (D-014)
- [x] Consumables: "Used up" (consumable products only); unused returned
- [x] Mark missing; found later (back into awaiting put-away)
- [x] Reconciliation summary + close event; closing with anything outstanding needs `events.close_with_exception` and a written note, and releases unpicked reservations
- [x] Event status moves forward from real movements only (preparing → ready for dispatch → dispatched → returning → reconciliation); never marks anything returned because the event ended
- [x] Operations workspace `/operations`: to pick (next 7 days), ready to dispatch, out at events (overdue flagged), awaiting put-away, quarantined, stored away from home
- [x] Global returns by asset tag: `/scan` finds the asset's event from its custody, receives it back (with condition) where you scanned, and puts it away (Phase 4, PR #7)

## Phase 4: extended operations

- [x] CSV import (PR #6, `/data`): templates, preview with nothing saved, column auto-mapping plus manual mapping, validation, duplicate detection in file and against the database, explicit create-only vs create-or-update for equipment, import valid rows only on request, summary and audit entry. Locations, equipment, assets, quantity stock (opening balances as `intake` movements). Tests: `tests/imports.test.ts`, browser `tests/e2e/data.mjs`
- [x] CSV export (`/api/export/[kind]`, `data.export` checked on the server, audited): inventory, balances, assets, locations, requirements, reservations, outstanding, issues/maintenance, movements, stocktake results
- [x] QR/barcode (PR #7): A4 label sheets for asset tags and locations (`/labels`, QR encodes `<app>/scan?c=CODE` so phone cameras open the app), `/scan` with handheld/keyboard scanner input and camera scanning where the browser supports BarcodeDetector, unknown codes reported, organisation-scoped lookup, scan shelf then item to put away (warns if not its home). Tests: `tests/scan.test.ts`, browser `tests/e2e/scan.mjs`. Location-scan-required put-away as an organisation setting: not yet (optional workflow today)
- [x] Label printer (Dave asked 22/12/2026, migration 0011): one press of **Print label** on an item, asset or location makes the QR code and text and prints a 40 × 12 mm label on a Marklife P15 over Bluetooth (`src/lib/label-printer.ts`, D-030, D-031). `/labels` prints a whole place at once, one label per type of equipment, and carries on after running out of labels. Tests: `tests/labels.test.ts`, browser `tests/e2e/label-printer.mjs` (stand-in printer). Not yet: real P15 print from this app; numbering valuable quantity items individually
- [x] Transfers (PR #8, `/transfers`, migration 0007): planned → in transit → received → put away, or cancelled before sending; reference, quantity or asset, source, destination, requested date, expected arrival, responsible person, notes, timestamps; in-transit stock has no location so it is never available at both ends; temporary moves keep the home, permanent moves change it at put-away (`home_change`). Tests: `tests/transfers.test.ts`, browser `tests/e2e/transfers.mjs`
- [x] Issues & maintenance module (PR #5): `issues` table (migration 0006), report from inventory / pick list / returns (damaged returns and missing items raise issues automatically), severity, assignee, expected completion, status, move for repair, close as repaired / no fault / found / written off (write-off needs `stock.adjust`), history on issue, product and event. Tests: `tests/issues.test.ts`, browser `tests/e2e/issues.mjs`
- [ ] Issue photographs (needs file storage; deferred)
- [x] Stocktakes (`/stocktakes`, migration 0008): start for a location and everything inside it, optionally one category; expected = what was stored there at the start (snapshot); count bulk quantities and found/not found for tagged items; add stock found that wasn't listed; submit; each difference reconciled by `stocktake.reconcile` with a required note (bulk: audited `correction` with the ST reference; tagged item not found: issue + `mark_missing`; or keep records). Refuses to correct a line whose stock moved after the count began. Items out at events, in transit, quarantined or missing are listed separately and never treated as missing. Printable count sheet, cancel, CSV export. Tests: tests/stocktakes.test.ts, tests/e2e/stocktakes.mjs
- [x] Reports (`/reports`, `reports.view`): availability for a date range (peak booking, free, over-booked), upcoming shortages, inventory by location, low stock, awaiting put-away, overdue returns, missing, damaged/out of service, open maintenance, utilisation, movement history, stocktake results. All live from the records, printable on A4, CSV download (`/api/report/[kind]`, needs `data.export`, audited). Tests: tests/reports.test.ts, tests/e2e/reports.mjs
- [x] Settings: organisation name, app name, logo (PNG/JPEG/WebP ≤ 200 KB, checked by content, stored inline), default turnaround used by new events; users and roles UI. Audited. Tests: tests/organisation.test.ts, tests/e2e/settings.mjs
- [x] Planning Center Calendar import (Dave asked 21/12/2026). Admin connects a Personal Access Token in Settings: it is checked against Planning Center, and the secret is stored AES-256-GCM encrypted with `SETTINGS_ENCRYPTION_KEY`. `/events/planning-center` lists upcoming events (rejected ones hidden, pending ones flagged); ticked ones become draft events with chosen site and prep/return margins. Never duplicates (unique external id). Changes made later in Planning Center are flagged, and applied only on "Update from Planning Center" (keeps prep/return margins and re-checks reservations). Migration 0009. Tests: tests/planning-center.test.ts (fake API), tests/e2e/planning-center.mjs (local stand-in API via `PLANNING_CENTER_API_URL`). Not yet tried against the real Planning Center account
- [x] Planning Center Services plans import (Dave asked 21/12/2026), on the same page as Calendar. Every service type's upcoming plans; a plan becomes one event running from its earliest time (rehearsals included) to its last; plans with no times are left out. Same change flagging and "Update from Planning Center". A token that sees only Calendar or only Services still works and the page says which is missing. external_id `services:<serviceTypeId>:<planId>`
- [ ] Planning Center automatic daily check (Dave said not wanted for now, 21/12/2026)
- [ ] Optional email notifications

## Interface and navigation (Dave asked 21/12/2026)

- [x] Settings cog at the top of every page (administrators); phone bottom bar has a fifth tab, Menu (`/menu`), listing every screen in groups plus account and sign out
- [x] One list of screens in `src/components/nav-items.ts` for the sidebar, Menu page and tabs; entries people may not open are hidden
- [x] Redesign stage 1: St Mungo's brand colours and Lexend (`src/app/globals.css` tokens), line icons (`src/components/Icon.tsx`), dock on a computer, purple top bar on phones, Menu as an icon grid on white; Dashboard is now Home, Operations is now Pick & return
- [x] Stage 2: Home led by the next job (`src/server/services/home.ts`): overdue returns first, then by date; then put-away, events to close and problems; only jobs the person's role allows. Tests: `tests/home.test.ts`
- [x] Stage 3: picking and returns as tick lists on a phone (`src/components/TickRow.tsx`, `events/[id]/ops.tsx`): grouped by place, one tap to pick, untick or return, less common choices behind the item's name; finished places fold away; picking in bulk takes kit from where it actually is. Test: `tests/e2e/operations.mjs`
- [x] Stage 4: Inventory (grouped by place on a phone, table on a computer), Events and Locations as tappable lists (`ListRow` in `ui.tsx`); filters are chips under the search box that apply at once (`src/components/FilterBar.tsx`). Tests: `tests/inventory-list.test.ts`, `tests/e2e/lists.mjs`
- [x] Stage 5: Settings split into sections (`src/components/settings-items.ts`): a list on a phone, a side menu on a computer; each section saves only its own fields. Tests: `tests/organisation.test.ts`, `tests/nav.test.ts`, `tests/e2e/settings.mjs`

## Phase 5: testing, refinement, deployment

- [x] Automated tests (Vitest, real Postgres): spec tests 1, 2, 3, 4, 5, 6, 7, 18 (idempotency part), 20 (pre-dispatch), 21, 23 (matrix + page gates)
- [ ] Spec tests 8–17, 19, 20 (post-dispatch), 22, 24, 25 and the critical end-to-end test
- [x] Browser check for kits `node tests/e2e/kits.mjs` (add nested kit, loop refused, event from template, volunteer read-only)
- [x] Browser smoke test `npm run test:smoke` (headless Chrome via puppeteer-core: login, main pages, confirm refusal, volunteer blocked from manager pages)
- [ ] Full browser E2E suite for the critical workflow once Phase 3 exists
- [x] Accessibility audit: `node tests/e2e/a11y.mjs` runs axe-core (WCAG 2.0–2.2 A/AA) on every main page, event tabs and phone layout, plus skip-link keyboard check. All clean (fixed nested link in the locations tree and unlabelled kit-list fields). A full manual screen-reader pass is still worth doing
- [x] Lint, type check, production build clean
- [x] Deployment and backup docs (`docs/DEPLOYMENT.md`)
- [x] Admin / event manager / volunteer quick-start guides, in the app at `/help` (printable); text in `src/content/guides.ts`, see `docs/guides/README.md`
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
| 8–17 Pick → put-away | ✅ | `tests/operations.test.ts` "Tests 8-11", "Tests 12-16", "Test 17"; browser: `tests/e2e/operations.mjs` |
| 18 Duplicate actions | ✅ | idempotency keys on every operation; "Tests 8-11" double-tap |
| 19 Reconciliation | ✅ | "Tests 12-16" (close refused without exception, allowed when clean) |
| 20 Cancellation | ✅ | "Test 20/21" + operations "Test 20" (after dispatch) |
| 21 Duplication | ✅ | "Test 20/21" |
| 22 Transfers | ✅ | `tests/transfers.test.ts` + `tests/e2e/transfers.mjs` |
| 23 Permissions | 🟡 matrix, page gates and site limits; action-level tests cover site limits only | `tests/permissions.test.ts`, `tests/site-access.test.ts`, `tests/e2e/site-limits.mjs` |
| 24 CSV import | ✅ | `tests/imports.test.ts` + `tests/e2e/data.mjs` |
| 25 Responsive | 🟡 manual screenshots desktop + 390px | |

## Known limitations / honest notes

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
