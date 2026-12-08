import { describe, expect, it } from "vitest";
import { describeAuditEntry, parseAuditCategory, type AuditLogRow } from "./view-model";

const me = "11111111-1111-1111-1111-111111111111";
const other = "22222222-2222-2222-2222-222222222222";
const options = { currentUserId: me, workspaceNames: new Map([["ws-1", "Sales"]]) };
const row = (overrides: Partial<AuditLogRow>): AuditLogRow => ({
  id: "entry", action: "x", entity_type: "x", entity_id: "33333333-3333-3333-3333-333333333333",
  user_id: me, metadata: {}, created_at: "2026-12-08T10:00:00Z", ...overrides,
});

describe("describeAuditEntry", () => {
  it("describes document events with the file, workspace, and error", () => {
    const view = describeAuditEntry(row({
      action: "document.processing_failed", entity_type: "document", user_id: null,
      metadata: { file_name: "q3.pdf", workspace_id: "ws-1", error: "No text layer.", source: "system" },
    }), options);
    expect(view).toMatchObject({
      label: "Document processing failed", tone: "danger",
      target: { text: "q3.pdf" }, actor: { kind: "system", text: "System" },
      details: ["Workspace: Sales", "No text layer."],
    });
  });

  it("shows both roles of a role change and who made it", () => {
    const view = describeAuditEntry(row({
      action: "member.role_changed", entity_type: "organization_member", user_id: me,
      metadata: { member_user_id: other, previous_role: "member", role: "viewer" },
    }), options);
    expect(view).toMatchObject({
      label: "Role changed", target: { text: "Member 22222222" }, actor: { kind: "you", text: "You" }, details: ["member → viewer"],
    });
  });

  it("marks cascaded removals", () => {
    const view = describeAuditEntry(row({
      action: "member.removed", entity_type: "organization_member", user_id: null,
      metadata: { member_user_id: other, role: "viewer", via_cascade: true },
    }), options);
    expect(view.details).toEqual(["Role: viewer", "Removed because the user account was deleted"]);
  });

  it("links approvals to their run and attributes other members by short ID", () => {
    const view = describeAuditEntry(row({
      action: "agent_run.approval_rejected", entity_type: "agent_run_step", user_id: other,
      metadata: { run_id: "run-1", tool_name: "save_report", reason: "Not yet" },
    }), options);
    expect(view).toMatchObject({
      label: "Action rejected", target: { text: "Tool save_report", href: "/agent-runs/run-1" },
      actor: { kind: "member", text: "Member 22222222" }, details: ["Reason: Not yet"],
    });
  });

  it("falls back to the raw action for unknown events and tolerates odd metadata", () => {
    const view = describeAuditEntry(row({ action: "billing.updated", entity_type: "billing", metadata: ["unexpected"] }), options);
    expect(view).toMatchObject({ label: "billing.updated", tone: "neutral", target: { text: "billing 33333333" }, details: [] });
  });
});

describe("parseAuditCategory", () => {
  it("accepts known categories only", () => {
    expect(parseAuditCategory("members")).toBe("members");
    expect(parseAuditCategory("constructor")).toBeUndefined();
    expect(parseAuditCategory(undefined)).toBeUndefined();
  });
});
