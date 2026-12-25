import { describe, expect, it } from "vitest";
import { memberLabel } from "./queries";

describe("memberLabel", () => {
  it("uses the email when there is one", () => {
    expect(memberLabel("ana@example.test", "a7100000-0000-0000-0000-000000000001")).toBe("ana@example.test");
  });

  it("falls back to a short user id for accounts without an email", () => {
    expect(memberLabel(null, "a7100000-0000-0000-0000-000000000001")).toBe("User a7100000");
    expect(memberLabel("", "a7100000-0000-0000-0000-000000000001")).toBe("User a7100000");
  });
});
