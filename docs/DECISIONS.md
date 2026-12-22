# Decisions, assumptions and deviations

| ID | Decision | Reason |
|---|---|---|
| D-001 | Plain SQL + postgres.js instead of an ORM | Integrity lives in constraints/triggers and transactional SQL; an ORM would hide it |
| D-002 | Own session auth rather than Supabase Auth | Portable to any Postgres host; fewer moving parts for a small organisation. Can be swapped |
| D-003 | Each event occurrence is its own `events` row; series in `event_series` | Spec requires per-occurrence requirements, reservations, checklists and history |
| D-004 | Next.js `cacheComponents` disabled | Every operational page reads live stock; caching would risk stale availability |
| D-005 | Bulk stock is grouped into **pools** = (product, home location) | Gives each unit a home without serialising it; put-away target and "misplaced" are well defined; availability is computed per pool |
| D-006 | Login throttling is in-memory per process | Adequate for a single instance; replace with a DB/Redis counter before scaling out |
| D-007 | Reservation interval is half-open `[prep_start, return_due + turnaround)` | Touching bookings do not overlap; turnaround gives inspection time |
| D-008 | Forecast capacity counts items currently out at other events | Their own allocation already occupies the overlapping time; physical readiness is shown separately ("ready now", "at risk") |
| D-009 | Auto-allocation only uses the event's preferred site | Spec: collecting from another site needs explicit confirmation (tick box) |
| D-010 | Requirements are deleted (with audit entry) when removed; allocations, movements, events and locations are never deleted | Requirements are planning data; history tables are immutable or archived |
| D-011 | Demo data lives in its own organisation flagged `is_demo` with an in-app banner | Never mixes invented data with real inventory |
| D-012 | UK defaults: `en-GB`, `Europe/London`, 24-hour, DD/MM/YYYY; datetime inputs are interpreted as London wall-clock time (BST-aware) | Spec section 1 |
| D-013 | Single organisation per deployment in practice; schema is multi-organisation (`organisation_id` everywhere, checked in every query) | Cheap to keep; protects against cross-organisation access |
| D-014 | Put-away to a location other than home counts toward the event's `qty_put_away`, while the stock stays flagged "stored away from home" | The event can be reconciled and closed truthfully; the relocation is tracked on the Operations workspace instead of holding the event open |
| D-015 | Inspection is recorded at the moment of return (condition chosen on receipt) rather than as a separate later step | Small volunteer team; one step fewer. Quarantine still needs a note, and nothing is ever auto put away |
| D-016 | Every quarantine or missing record has an issue that holds the stock (`issues.held_state`); closing the issue is the only way back into service or out of the inventory | One place to see why kit is unavailable and who is fixing it; nothing is released silently |
| D-017 | A problem found while picking shrinks (or releases) the reservation instead of keeping a reservation on broken stock | The event then shows an honest shortage and the manager can reserve a replacement; the problem stock can't be dispatched |
| D-018 | Missing kit that left with an event is found through the event (Returns tab), not the issue page; the issue closes automatically | Keeps the event's counters (returned / missing) right |
| D-019 | CSV import applies valid rows one at a time through the normal services (not one big transaction) after a full re-validation | Every row gets the same audit trail as a manual entry; a late failure is reported per line and never leaves a half-applied row. "Only if no errors" is the default |
| D-020 | Exported text cells starting with = + - @ are prefixed with ' | Stops spreadsheet formula injection from item names or notes |
| D-021 | "Dispatched" and "in transit" are one transfer status (`in_transit`) | Once it leaves the source it is moving; a separate click added nothing for a small team |
| D-022 | A permanent bulk transfer is recorded as two `home_change` lines (leave old pool, join new pool) linked to the transfer | Bulk stock is pooled by home location; the ledger stays balanced and traceable |
| D-023 | A stocktake's expected quantities are a snapshot taken when counting starts; a correction is refused if that stock has since moved | Counts can take hours while events run; correcting against a moving balance would silently undo real movements |
| D-024 | Counts are entered by anyone with `stocktake.count`; only `stocktake.reconcile` turns a difference into a stock change, always with a note | Spec: counts must not overwrite inventory automatically; reconciliation must be authorised |
| D-025 | "Conflicts" are shown as over-booking in the Availability report and as unreserved need in Upcoming shortages, not a separate report | Asset double-booking is already blocked by the database and bulk over-booking by the service; the only conflicts that can arise are stock becoming unusable after it was reserved |
| D-026 | Utilisation = reserved unit-hours ÷ (units owned × hours in the period), using the reservation window (prep to return turnaround) | Reflects how long kit is actually unavailable to other events, not just the event's own hours |
| D-027 | Planning Center import is pick-and-import into draft events, with later changes flagged rather than synced automatically | Spec forbids silently overwriting records; equipment reservations depend on event times, so a time change must be a deliberate, re-checked edit |
| D-028 | Planning Center uses a Personal Access Token stored encrypted in the database, not OAuth | Planning Center documents PATs for a single church's own server; avoids registering a public OAuth app. Secret is encrypted with a host-level key so a database leak alone doesn't expose it |
| D-029 | Built-in kit is marked per stock pool (`built_in_stock`) and worked out live from the event's venue (`events.venue_site_id`, view `event_built_in`), not copied on to each event. It covers a requirement before anything is reserved | Installed kit never moves, so reserving, picking and returning it is wasted work; one tick per venue keeps every event right, including when something installed breaks |
| D-030 | Labels print straight from the browser to a Marklife P15 over Web Bluetooth, using thermoprint's printing code copied into `src/vendor/thermoprint` (MIT) | Dave tested thermoprint on their P15 (22/12/2026). It isn't on npm. No app or driver to install, but it needs Chrome on Android or a computer: iPhones and Firefox get the A4 sheets instead |
| D-031 | Small labels hold `HTTPS://<APP>/S/<n>` in capitals, with `n` given out on first print and never changed | On a 12 mm label the code must stay at 25 squares to print at 3 dots (0.375 mm) each. Capitals and a short number keep it there up to label 99999; asset tags and location ids would not |
