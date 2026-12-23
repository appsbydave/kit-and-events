/**
 * Quick-start guides, shown in the app at /help (and printable from there).
 * Written in a small Markdown subset: "## " headings, "1. " and "- " lists,
 * **bold**, and blank lines between paragraphs. Keep the wording plain.
 */
export type Guide = { slug: "volunteer" | "event-manager" | "admin"; title: string; audience: string; body: string };

export const GUIDES: Guide[] = [
  {
    slug: "volunteer",
    title: "Volunteer quick start",
    audience: "For anyone helping to pack, set up, return or count equipment.",
    body: `
## Signing in

1. Go to the site address you were given and sign in with your email and the temporary password.
2. You'll be asked to choose your own password straight away.
3. On a phone, the buttons along the bottom take you to Home, Events, Inventory and Scan.

## Picking kit for an event

1. Open **Pick & return**, or open the event and choose the **Pick & Dispatch** tab.
2. Kit is grouped by the place it's kept, in walking order. Fetch each item, then tap the circle beside it. Tap it again if you ticked it by mistake.
3. For tagged items (they have a code like MIC-01), pick the exact one listed. Or scan instead of ticking: use the scan box at the top of the tab (or **Scan with camera**). An item's tag picks that item; a box or equipment label picks everything of that kind still to pick. Scanning never sends anything out.
4. If something isn't there or is broken, tap its name, then **Report a problem**, and say what's wrong. Don't take a substitute without telling the event manager.
5. When everything is ticked and the kit is ready to leave, tell a kit coordinator. They tap **Send out everything picked**; volunteers don't see that button.
6. Printing a pick list doesn't change anything. Only ticking does.

## Bringing kit back

1. Open the event's **Returns & Put-away** tab.
2. Put each item back on its shelf, then tap the circle beside it, or scan its tag or box label in the scan box at the top of the tab. A return can't be unticked. Nothing is marked returned automatically just because the event ended.
3. If something is damaged, missing or used up, or only some of it came back, tap its name and choose what happened.
4. Kit that's back but not on its shelf yet is listed under **Waiting to be put away**. Tick it once it's there, or tap its name to say where it actually went.

## Scanning labels

1. Tap **Scan** and point the camera at a QR label, or type the code.
2. Scanning an item shows where it belongs and what state it's in.
3. Scanning a shelf label first, then items, puts them away to that shelf.

## Counting a cupboard (stocktake)

1. Open **Stocktakes** and open the one you've been asked to count.
2. Enter how many you can see of each item, and Found or Not found for tagged items. Use the note box for anything odd.
3. Press **Save counts** as you go, and **Save and submit for checking** when every line is counted.
4. Counting never changes stock. Someone with permission checks the differences.

## If something goes wrong

- Every action shows a clear message. If it says nothing was saved, try again or tell the event manager.
- Report broken or missing kit under **Issues & Maintenance**, or with **Report a problem** while picking.
`,
  },
  {
    slug: "event-manager",
    title: "Event manager quick start",
    audience: "For people who plan events and their equipment.",
    body: `
## Create an event

1. **Events → Create event**, or start from a template to copy its kit list and suggested times. If the event is already in Planning Center, use **Events → Import from Planning Center** instead: tick Calendar events or Services plans and they come in as drafts. A Services plan runs from its first time (including rehearsals) to its last. If someone changes the event in Planning Center later, the import page shows what changed and lets you apply it.
2. **Preparation starts** is when kit is reserved from, and **Equipment due back** is when it should return. The turnaround after that is time to check kit before anyone else can book it.
3. Save. You'll go straight to the kit list.

## Build the kit list

1. On the **Kit List** tab, tap **Add to this event** beside a standard kit to put the whole kit on the list. **Take it off** undoes it. Use **−** and **+** beside a line to change how many you need, for example 3 mic stands instead of 6. It saves as you tap, and anything you no longer need is free for other events.
2. Kit that's built in at the venue is included for you, with nothing to reserve or pick. If the app asks where the event is, tap the venue.
3. Add other kits (bundles such as "Small PA") or individual items.
4. Need something that isn't normal kit, such as a box of gospels, some benches or flowers? Add it under **One-off items** with how many and where to collect it from. It goes on the pick, return and printed lists for this event only, and never joins the inventory.
5. Quantities from several kits add together into one list. The app shows anything short across all your events at the same time.
6. Press **Confirm and reserve** when the list is ready. This holds the stock, so no other event can book the same kit. If anything is short, you'll see exactly what and from which venue.
7. If you must go ahead short, tick to acknowledge the shortage and say why.

## Print what the team needs

- The **Print** buttons give an A4 kit list and pick list grouped by shelf. Printing never changes stock.

## On the day and afterwards

1. Volunteers pick, or you can. When the kit leaves, a kit coordinator or administrator taps **Send out everything picked** on the **Pick & Dispatch** tab. Event managers don't see that button.
2. After the event, a volunteer or kit coordinator records what came back on **Returns & Put-away**. Anything not back stays "out" and shows as overdue after the due date.
3. Close the event when everything is back, put away, or recorded as missing or damaged. You can't close it with kit unaccounted for, unless you write down why.

## Moving kit between venues

- A kit coordinator or administrator uses **Transfers** to send stock to another venue for a while, or permanently (which changes its home). It is marked in transit until the other end confirms receipt.

## Useful reports

- **Reports → Availability** shows what's free for a set of dates. **Upcoming shortages** lists events that still need kit. **Overdue returns** lists what hasn't come back.
`,
  },
  {
    slug: "admin",
    title: "Administrator quick start",
    audience: "For the people who set up and look after the system.",
    body: `
## First steps

1. Sign in and change the temporary password.
2. **Settings** (the cog at the top of every page): set the name and logo under **Organisation**, and the turnaround time under **Event defaults**.
3. **Settings → People and roles → Add a person** for each person. Give them a role: Administrator, Event manager, Kit coordinator / storekeeper, Volunteer or Read-only. A role can be limited to one venue: the person can still look at everything, but can only change things at that venue. Add several administrators so you're never locked out.
4. The temporary password is shown once. Pass it on securely. They must change it when they first sign in.

## Set up locations and equipment

1. **Locations**: build venues, then rooms, cupboards and shelves inside them. Each item has a **home** shelf, which is where put-away sends it back to.
2. **Inventory → Add equipment**: tagged items (each one has its own code, like a microphone) or bulk stock (like cables or chairs). Set a minimum stock for consumables to get low-stock warnings.
3. Bringing in a spreadsheet? Use **Import & export**. Download the template, upload your CSV and check the preview. Nothing is saved until you confirm, and existing records are never silently overwritten.
4. **Kits & Templates**: make reusable kits ("Small PA") and event templates ("Sunday service"). Tick **Standard kit** on a kit to make it a button on every event. Under **Built-in kit**, tick what is installed at each venue so nobody has to pick it.
5. Print QR labels from an item's page or a location's page (**QR labels**, A4, 3 × 8 per sheet).

## Planning Center

1. **Settings → Planning Center**: follow the link to Planning Center's Personal Access Tokens page, press **Create token**, and paste its **Client ID** and **Secret**. Don't use an OAuth application.
2. Event managers can then use **Events → Import from Planning Center** to bring in upcoming Calendar events and Services plans as drafts. The token's owner needs access to Calendar, Services, or both.

## Keeping stock accurate

- **Stocktakes**: start one for a venue or cupboard. Volunteers count, and you reconcile each difference with a note. Corrections are written to the history and can't be deleted.
- **Issues & Maintenance**: track repairs, and write off kit that can't be fixed. Writing off needs the stock-adjust permission.
- Every movement is recorded with who did it and when. Use **Reports → Movement history**, or export it.

## Backups and data

- The database is backed up by the hosting provider. See docs/DEPLOYMENT.md in the code repository for restore steps.
- **Import & export** downloads any list as CSV, for your own records.
`,
  },
];
