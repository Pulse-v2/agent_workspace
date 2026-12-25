import type { OrganizationRole } from "@ai-agent/shared";
import type { AppContext } from "@/features/app/context";

export type OrganizationMember = { memberId: string; userId: string; label: string; role: OrganizationRole; createdAt: string };

/** auth.users.email is null for phone and anonymous accounts, although the generated type says string. */
export function memberLabel(email: string | null, userId: string): string {
  return email || `User ${userId.slice(0, 8)}`;
}

/** Members of the current organization with their emails. Admins only; the database function enforces it. */
export async function listOrganizationMembers(context: Pick<AppContext, "supabase" | "organization">): Promise<OrganizationMember[]> {
  const { data, error } = await context.supabase.rpc("list_organization_members", { p_organization_id: context.organization.id });
  if (error) {
    console.error("Listing organization members failed", { code: error.code });
    return [];
  }
  return data.map((row) => ({
    memberId: row.member_id, userId: row.user_id, label: memberLabel(row.email, row.user_id), role: row.role as OrganizationRole, createdAt: row.created_at,
  }));
}
