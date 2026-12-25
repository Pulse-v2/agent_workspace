import { describe, expect, it } from "vitest";
import { memberIdSchema, updateMemberRoleSchema } from "./members";

describe("member role validation", () => {
  it("accepts the three organization roles", () => {
    for (const role of ["admin", "member", "viewer"]) {
      expect(updateMemberRoleSchema.parse({ role })).toEqual({ role });
    }
  });

  it("rejects unknown roles and missing input", () => {
    expect(updateMemberRoleSchema.safeParse({ role: "owner" }).success).toBe(false);
    expect(updateMemberRoleSchema.safeParse({ role: "Admin" }).success).toBe(false);
    expect(updateMemberRoleSchema.safeParse({}).success).toBe(false);
  });

  it("drops fields other than the role", () => {
    expect(updateMemberRoleSchema.parse({ role: "viewer", user_id: "x", organization_id: "y" })).toEqual({ role: "viewer" });
  });

  it("requires a UUID member id", () => {
    expect(memberIdSchema.safeParse("a7600000-0000-0000-0000-000000000001").success).toBe(true);
    expect(memberIdSchema.safeParse("1").success).toBe(false);
  });
});
