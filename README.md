# Kit & Events

Internal web app for managing equipment, storage locations, reusable kits, events, reservations,
picking, dispatch, returns and put-away. Built for churches, schools, charities and small
production teams with several sites and a mix of staff and volunteers.

> **The right equipment, in the right place, at the right time, with every item accounted for afterwards.**

**Status:** foundations, inventory, locations, events and the reservation engine are working
and tested. Picking, dispatch, returns and printing are next. See
[`DEVELOPMENT_CHECKLIST.md`](DEVELOPMENT_CHECKLIST.md) for exactly what is done and what isn't.

## Quick start (local)

Requirements: Node 20+, PostgreSQL 15+.

```bash
npm install
cp .env.example .env            # edit DATABASE_URL / TEST_DATABASE_URL
createdb kit_dev && createdb kit_test
npm run db:migrate
npm run db:seed-demo            # optional demo organisation, prints sign-in details
npm run dev                     # http://localhost:3000
```

Create a real organisation and admin instead of (or as well as) the demo:

```bash
npm run user:create -- --org "St Example's" --email admin@example.org --name "Admin" --role admin
```

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` / `build` / `start` | Next.js |
| `npm test` | Vitest against `TEST_DATABASE_URL` (wiped and migrated each run) |
| `npm run typecheck`, `npm run lint` | TypeScript and ESLint |
| `npm run db:migrate` | Apply new SQL migrations |
| `npm run db:seed-demo` | Create the clearly-labelled demo organisation |
| `npm run user:create` | Create/update a user and role |

## Documentation

- [`DEVELOPMENT_CHECKLIST.md`](DEVELOPMENT_CHECKLIST.md): progress, next steps, test map
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md): stack and where code goes
- [`docs/DATA_MODEL.md`](docs/DATA_MODEL.md): ERD and tables
- [`docs/LIFECYCLE_RULES.md`](docs/LIFECYCLE_RULES.md): stock states, availability rules
- [`docs/DECISIONS.md`](docs/DECISIONS.md): decisions and assumptions
- [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md): environment, deployment, backup and restore

## Roles

Administrator · Event manager · Kit coordinator/storekeeper · Volunteer · Read-only.
Permissions are enforced on the server for every page and action (`src/server/permissions.ts`).
