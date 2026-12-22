import { describe, expect, it } from "vitest";
import { runtimeDatabase } from "@/server/db";

describe("runtime database address", () => {
  const session = "postgres://kit_app.abc:pw@aws-0-eu-west-2.pooler.supabase.com:5432/postgres";
  it("uses Supabase's transaction pooler (port 6543) for a session-mode pooler address", () => {
    const r = runtimeDatabase(session, "");
    expect(r.transactionMode).toBe(true);
    expect(new URL(r.url).port).toBe("6543");
    expect(r.url.replace(":6543", ":5432")).toBe(session);
  });
  it("can be switched back to session mode", () => {
    expect(runtimeDatabase(session, "session")).toEqual({ url: session, transactionMode: false });
  });
  it("leaves other databases alone", () => {
    expect(runtimeDatabase("postgres://kit:kit@localhost:5432/kit_dev", "")).toEqual({ url: "postgres://kit:kit@localhost:5432/kit_dev", transactionMode: false });
  });
});
