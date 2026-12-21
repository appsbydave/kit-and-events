# Equipment lifecycle and availability rules

## Physical states (`stock_state`)

Every serviceable unit is in exactly one state. Assets store it on the row; bulk stock stores
quantities per (pool, current location / event custody, state) in `stock_balances`.

| State | Meaning | Where it is | Counts as forecast capacity? | Ready to collect now? |
|---|---|---|---|---|
| `stored` | In storage | `current_location_id` (compare with home: different = **not in home location**) | Yes | Only if current = home and condition good |
| `picked` | Picked/staged for an event, not left yet | a location (source, prep area or case) | Yes (allocated) | No |
| `dispatched` | Left with an event | event custody (`custody_event_id`, no location) | Yes (allocated) | No |
| `in_transit` | Inter-site transfer underway | no location | Yes | No |
| `awaiting_inspection` | Received back, condition unconfirmed | receiving location | Yes (at risk) | No |
| `awaiting_putaway` | Inspected OK, not yet in home location | where it was received | Yes (at risk) | No |
| `quarantined` | Damaged / faulty / incomplete | quarantine/repair location | **No** | No |
| `missing` | Unaccounted for | none | **No** | No |

Terminal outcomes **consumed**, **written off** and **disposed** remove stock from balances (assets get
`retired_at`) and exist only as ledger movements.

"Reserved" is **not** a physical state: it is an allocation over a time period. An item can be
reserved for next week while `stored` on its shelf today. Reserved and physical quantities are
never added together.

## Home vs current location

- Home (`assets.home_location_id`, or the pool's `home_location_id`) changes only through an
  authorised `home_change` movement.
- Every other movement changes current location/state only.
- Put-away is complete only when the item is `stored` **and** current = home.
- Putting it somewhere else records the actual location (with a reason); it shows on Operations →
  "Stored away from home" and is still at risk for future bookings. For the event's reconciliation it
  counts as put away (`qty_put_away`), because the event's job is done; the misplacement is now a
  store-room task, not an event task (D-014).
- Inspection happens on receipt: the person receiving chooses good / damaged / faulty / incomplete.
  Good items go to awaiting put-away (or straight to the shelf when received at home); anything else
  goes to quarantine and needs a note.
- Printing a kit list or pick list never changes stock, allocations or event status.

## Allocation counters (per allocation row, enforced by CHECK constraints)

```
0 ≤ picked ≤ quantity
0 ≤ dispatched ≤ picked
returned + consumed + missing ≤ dispatched
put_away ≤ returned,  damaged ≤ returned
released ⇒ picked = 0          (stock that left can't be "un-reserved")
```

Outstanding at event = dispatched − returned − consumed − missing.
Awaiting put-away = returned − put_away − damaged.

## Availability (reservation engine)

- Reservation period of an event: `[prep_start, return_due + turnaround)` (half-open).
- Pool capacity = units in the pool not `quarantined`/`missing`/retired.
- For a proposed period, booked = **peak** simultaneous demand of overlapping non-released
  allocations in that pool (sweep line, ends before starts at equal times).
- Free = capacity − booked. Reservations above free are refused.
- Serialised assets additionally: `EXCLUDE USING gist (asset_id WITH =, period WITH &&)` for
  non-released allocations.
- Concurrency: bulk reservation locks the product row `FOR UPDATE`; asset reservations are
  serialised by the exclusion constraint. Event date changes move all allocation periods and
  re-run both checks in one transaction.
- Drafts do not reserve. Confirmation reserves from the event's site; other sites need an explicit
  confirmation. Shortages block confirmation unless an authorised user records an
  acknowledgement, which stays visible.
- Forecast vs actual: "ready now" (stored at home, good) is shown separately from forecast free
  capacity. Items out, awaiting inspection/put-away or misplaced are "at risk".

## Event status

Status is a planning label. It never stands in for movements: equipment is only "returned" when a
`return` movement exists, only "put away" when a `put_away` movement puts it in its home location.
Ending an event changes nothing physically. Cancelling releases only unpicked allocations.
