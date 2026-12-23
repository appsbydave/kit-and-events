import { describe, expect, it } from "vitest";
import { databaseConnection } from "@/lib/db-url";

describe("Database address", () => {
  const pooler = (port: string) => `postgres://kit_app.ref:p%4054:5432x@aws-0-eu-west-2.pooler.supabase.com${port}/postgres?sslmode=require`;
  it("uses the pooler's transaction mode, without prepared statements or overlapping queries", () => {
    for (const port of [":5432", "", ":6543"]) expect(databaseConnection(pooler(port))).toEqual({ url: pooler(":6543"), prepare: false, max_pipeline: 1 });
  });
  it("leaves other databases alone", () => {
    expect(databaseConnection("postgres://kit:kit@localhost:5432/kit_dev").url).toBe("postgres://kit:kit@localhost:5432/kit_dev");
  });
});
