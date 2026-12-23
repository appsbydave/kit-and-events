# Deployment, backups and restore

## Environment variables

| Variable | Required | Notes |
|---|---|---|
| `DATABASE_URL` | yes | Postgres 15+ connection string. Needs `pgcrypto`, `btree_gist`, `citext` extensions (available on Supabase, Neon, RDS) |
| `DATABASE_POOL_SIZE` | no | default 4 per running instance. On serverless hosts use a pooled URL. A Supabase pooler address is always used in transaction mode (port 6543), one query at a time per connection, see `src/lib/db-url.ts` |
| `SESSION_TTL_HOURS` | no | default 336 (14 days) |
| `COOKIE_SECURE` | prod | `true` behind HTTPS |
| `SETTINGS_ENCRYPTION_KEY` | for Planning Center | Any long random string (e.g. `openssl rand -base64 32`). Encrypts stored connection secrets. Don't change it once set, or Planning Center must be reconnected |
| `APP_URL` | no | Public address printed into QR labels |
| `TEST_DATABASE_URL` | tests only | **wiped** by `npm test`; never point at real data |

Never commit `.env`. Secrets live in the host's environment settings.

## First deployment

1. Create a Postgres database (e.g. Supabase project → Database → connection string).
2. `DATABASE_URL=... npm run db:migrate`
3. Create the first administrator:
   `DATABASE_URL=... npm run user:create -- --org "Your Organisation" --email you@example.org --name "Your Name" --role admin`
   (prints a temporary password; set `KE_PASSWORD` to choose one).
4. Deploy the Next.js app (Vercel: import the repo, set env vars; or `npm run build && npm start` on any Node 20+ host).
5. Check `GET /api/health` returns `{"ok":true}`.
6. Do **not** run `db:seed-demo` on a production database unless you want the separate demo organisation.

Migrations are forward-only. Run `npm run db:migrate` before starting a new release.

## Backups

- Managed hosts: enable daily automated backups / point-in-time recovery (Supabase Pro, Neon, RDS).
- Additionally, a nightly logical dump kept off-site:
  ```
  pg_dump --format=custom --no-owner "$DATABASE_URL" > kit-$(date +%F).dump
  ```
  Keep at least 30 daily and 12 monthly copies. Test a restore every quarter.

## Restore

```
createdb kit_restore
pg_restore --no-owner --dbname "postgres://.../kit_restore" kit-YYYY-MM-DD.dump
```
Point `DATABASE_URL` at the restored database, run `npm run db:migrate` (applies any newer
migrations), start the app and check `/api/health`. The movement ledger and audit log are
restored with everything else, so history is intact.

## Data export

Until the CSV export UI (Phase 4) exists, administrators can export with `pg_dump` or
`psql -c "\copy (SELECT ...) TO 'file.csv' CSV HEADER"`.
