import type { Json } from "@/lib/supabase/database.types";

export type AuditLogRow = {
  id: string;
  action: string;
  entity_type: string;
  entity_id: string | null;
  user_id: string | null;
  metadata: Json;
  created_at: string;
};

export const auditCategories = {
  documents: { label: "Documents", entityTypes: ["document"] },
  members: { label: "Members and roles", entityTypes: ["organization_member"] },
  runs: { label: "Runs and approvals", entityTypes: ["agent_run", "agent_run_step"] },
  reports: { label: "Reports", entityTypes: ["artifact"] },
  organization: { label: "Organization", entityTypes: ["organization"] },
} as const;
export type AuditCategory = keyof typeof auditCategories;

export const parseAuditCategory = (value: string | undefined): AuditCategory | undefined =>
  value && Object.hasOwn(auditCategories, value) ? (value as AuditCategory) : undefined;

export type AuditTone = "neutral" | "success" | "warning" | "danger";

export type AuditEntryView = {
  id: string;
  createdAt: string;
  action: string;
  label: string;
  tone: AuditTone;
  target: { text: string; href?: string };
  actor: { kind: "you" | "member" | "system"; text: string };
  details: string[];
};

const shortId = (id: string) => id.slice(0, 8);

function readMetadata(metadata: Json) {
  const record = metadata && typeof metadata === "object" && !Array.isArray(metadata) ? metadata : {};
  return {
    string: (key: string) => {
      const value = record[key];
      return typeof value === "string" && value.length > 0 ? value : undefined;
    },
    flag: (key: string) => record[key] === true,
  };
}

const labels: Record<string, { label: string; tone: AuditTone }> = {
  "organization.created": { label: "Organization created", tone: "success" },
  "document.uploaded": { label: "Document uploaded", tone: "neutral" },
  "document.indexed": { label: "Document indexed", tone: "success" },
  "document.processing_failed": { label: "Document processing failed", tone: "danger" },
  "document.retry_requested": { label: "Document processing retried", tone: "neutral" },
  "document.deleted": { label: "Document deleted", tone: "warning" },
  "member.added": { label: "Member added", tone: "success" },
  "member.role_changed": { label: "Role changed", tone: "warning" },
  "member.removed": { label: "Member removed", tone: "warning" },
  "agent_run.cancelled": { label: "Run cancelled", tone: "warning" },
  "agent_run.approval_approved": { label: "Action approved", tone: "success" },
  "agent_run.approval_rejected": { label: "Action rejected", tone: "danger" },
  "artifact.created": { label: "Report saved", tone: "success" },
};

/** Turns a raw audit row into what the audit log page shows. Unknown actions fall back to their raw name. */
export function describeAuditEntry(
  row: AuditLogRow,
  options: { currentUserId: string; workspaceNames: Map<string, string> },
): AuditEntryView {
  const meta = readMetadata(row.metadata);
  const known = labels[row.action];
  const details: string[] = [];
  let target: AuditEntryView["target"] = { text: row.entity_id ? `${row.entity_type} ${shortId(row.entity_id)}` : row.entity_type };

  const workspaceId = meta.string("workspace_id");
  const workspaceName = workspaceId ? options.workspaceNames.get(workspaceId) : undefined;

  switch (row.entity_type) {
    case "document": {
      target = { text: meta.string("file_name") ?? "Document" };
      if (workspaceName) details.push(`Workspace: ${workspaceName}`);
      const error = meta.string("error");
      if (error) details.push(error);
      if (meta.flag("via_cascade")) details.push("Removed together with its workspace");
      break;
    }
    case "organization_member": {
      const memberId = meta.string("member_user_id");
      target = { text: memberId === options.currentUserId ? "You" : memberId ? `Member ${shortId(memberId)}` : "Member" };
      const role = meta.string("role");
      const previousRole = meta.string("previous_role");
      if (previousRole && role) details.push(`${previousRole} → ${role}`);
      else if (role) details.push(`Role: ${role}`);
      if (meta.flag("via_cascade")) details.push("Removed because the user account was deleted");
      break;
    }
    case "agent_run": {
      if (row.entity_id) target = { text: `Run ${shortId(row.entity_id)}`, href: `/agent-runs/${row.entity_id}` };
      const previous = meta.string("previous_status");
      if (previous) details.push(`Was ${previous.replace(/_/g, " ")}`);
      break;
    }
    case "agent_run_step": {
      const runId = meta.string("run_id");
      const tool = meta.string("tool_name");
      target = { text: tool ? `Tool ${tool}` : "Approval", href: runId ? `/agent-runs/${runId}` : undefined };
      const reason = meta.string("reason");
      if (reason) details.push(`Reason: ${reason}`);
      break;
    }
    case "artifact": {
      if (row.entity_id) target = { text: "Report", href: `/artifacts/${row.entity_id}` };
      if (meta.string("source") === "agent") details.push("Saved by an agent after approval");
      break;
    }
    case "organization": {
      target = { text: "Organization" };
      break;
    }
  }

  const actor: AuditEntryView["actor"] = row.user_id === null
    ? { kind: "system", text: "System" }
    : row.user_id === options.currentUserId
      ? { kind: "you", text: "You" }
      : { kind: "member", text: `Member ${shortId(row.user_id)}` };

  return {
    id: row.id,
    createdAt: row.created_at,
    action: row.action,
    label: known?.label ?? row.action,
    tone: known?.tone ?? "neutral",
    target,
    actor,
    details,
  };
}
