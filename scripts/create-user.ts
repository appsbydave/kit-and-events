/**
 * Create a user (and the organisation, the first time).
 *   npm run user:create -- --email you@example.org --name "Your Name" --role admin [--org "Organisation name"] [--site <siteId>]
 * Prompts for nothing: the password is read from the KE_PASSWORD env var or generated and printed once.
 */
import "dotenv/config";
import { randomBytes } from "node:crypto";
import postgres from "postgres";
import { databaseConnection } from "../src/lib/db-url";
import bcrypt from "bcryptjs";

const args = Object.fromEntries(
  process.argv.slice(2).reduce<[string, string][]>((acc, a, i, all) => (a.startsWith("--") ? [...acc, [a.slice(2), all[i + 1]]] : acc), []),
);
const ROLES = ["admin", "event_manager", "storekeeper", "volunteer", "read_only"];

async function main() {
  const { email, name, role = "admin", org: orgName, site } = args;
  if (!email || !name || !ROLES.includes(role)) {
    console.error(`Usage: --email <email> --name "<name>" --role <${ROLES.join("|")}> [--org "<organisation>"] [--site <siteId>]`);
    process.exit(1);
  }
  const { url, ...pooling } = databaseConnection(process.env.DATABASE_URL!);
  const sql = postgres(url, { ...pooling, max: 1, onnotice: () => {} });
  try {
    let [org] = await sql<{ id: string }[]>`SELECT id FROM organisations WHERE NOT is_demo ORDER BY created_at LIMIT 1`;
    if (!org) {
      if (!orgName) throw new Error("No organisation exists yet: pass --org \"Your organisation\" to create it.");
      [org] = await sql<{ id: string }[]>`INSERT INTO organisations (name) VALUES (${orgName}) RETURNING id`;
      console.log(`Created organisation ${orgName}`);
    }
    const password = process.env.KE_PASSWORD ?? randomBytes(9).toString("base64url");
    if (password.length < 10) throw new Error("Password must be at least 10 characters.");
    const hash = await bcrypt.hash(password, 12);
    const [u] = await sql<{ id: string }[]>`
      INSERT INTO users (organisation_id, email, display_name, password_hash) VALUES (${org.id}, ${email.toLowerCase()}, ${name}, ${hash})
      ON CONFLICT (email) DO UPDATE SET display_name = EXCLUDED.display_name, password_hash = EXCLUDED.password_hash
      RETURNING id`;
    await sql`INSERT INTO user_roles (user_id, role, site_id) VALUES (${u.id}, ${role}, ${site ?? null}) ON CONFLICT DO NOTHING`;
    console.log(`User ${email} (${role}) ready.${process.env.KE_PASSWORD ? "" : ` Temporary password: ${password}`}`);
  } finally {
    await sql.end();
  }
}
main().catch((e) => { console.error(e.message ?? e); process.exit(1); });
