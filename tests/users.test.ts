import { describe, expect, it } from "vitest";
import { sql } from "@/server/db";
import { verifyPassword } from "@/server/auth/password";
import { changeOwnPassword, createUser, resetPassword, setUserActive, updateUser } from "@/server/services/users";
import { makeLocation, makeOrg } from "./helpers";

describe("User administration", () => {
  it("adds several admins with temporary passwords and protects the last admin", async () => {
    const org = await makeOrg();
    const { id: a2, password } = await createUser(org.admin, { email: "Second.Admin@Example.test", displayName: "Second", grants: [{ role: "admin", siteId: null }] });
    const [row] = await sql`SELECT email, must_change_password, password_hash FROM users WHERE id = ${a2}`;
    expect(row.email).toBe("second.admin@example.test");
    expect(row.must_change_password).toBe(true);
    expect(await verifyPassword(password, row.password_hash)).toBe(true);
    await expect(createUser(org.admin, { email: "second.admin@example.test", displayName: "Dupe", grants: [{ role: "volunteer", siteId: null }] })).rejects.toThrow(/already exists/);

    // Original admin can be demoted because another admin exists...
    await updateUser({ id: a2, organisationId: org.orgId }, org.admin.id, { email: `${org.admin.id}@example.test`, displayName: "First", grants: [{ role: "volunteer", siteId: null }] });
    // ...but the remaining admin can't deactivate themselves or be demoted.
    await expect(setUserActive({ id: a2, organisationId: org.orgId }, a2, false)).rejects.toThrow(/own account/);
    await expect(updateUser({ id: a2, organisationId: org.orgId }, a2, { email: "second.admin@example.test", displayName: "Second", grants: [{ role: "volunteer", siteId: null }] })).rejects.toThrow(/only administrator/);
  });

  it("limits roles to sites in the organisation and resets/changes passwords", async () => {
    const org = await makeOrg();
    const site = await makeLocation(org.orgId, "Site", "site");
    const other = await makeOrg();
    const otherSite = await makeLocation(other.orgId, "Elsewhere", "site");
    await expect(createUser(org.admin, { email: "x@example.test", displayName: "X", grants: [{ role: "storekeeper", siteId: otherSite }] })).rejects.toThrow(/valid site/);
    const { id } = await createUser(org.admin, { email: "y@example.test", displayName: "Y", grants: [{ role: "storekeeper", siteId: site }] });
    const temp = await resetPassword(org.admin, id);
    const me = { id, organisationId: org.orgId };
    await expect(changeOwnPassword(me, { current: "wrong-password", next: "brand-new-pass", confirm: "brand-new-pass" })).rejects.toThrow(/incorrect/);
    await expect(changeOwnPassword(me, { current: temp, next: "short", confirm: "short" })).rejects.toThrow(/10 characters/);
    await changeOwnPassword(me, { current: temp, next: "brand-new-pass", confirm: "brand-new-pass" });
    const [row] = await sql`SELECT must_change_password FROM users WHERE id = ${id}`;
    expect(row.must_change_password).toBe(false);
  });
});
