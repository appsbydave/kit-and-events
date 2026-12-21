import "dotenv/config";
import postgres from "postgres";
import { migrate } from "../scripts/migrate";

/** Wipes the TEST database and re-applies all migrations before the run. */
export default async function setup() {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error("TEST_DATABASE_URL must be set to run tests (it will be wiped).");
  if (url === process.env.DATABASE_URL_PRODUCTION) throw new Error("Refusing to wipe a production database.");
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  await sql.unsafe("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  await sql.unsafe("DROP SEQUENCE IF EXISTS event_reference_seq");
  await sql.end();
  await migrate(url, false);
}
