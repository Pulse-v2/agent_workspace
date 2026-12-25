import { ApiError, fromPostgrestError, ok, readJson, withAuth } from "@/lib/api/http";
import { memberIdSchema, updateMemberRoleSchema } from "@/lib/validations/members";

type Params = { params: Promise<{ id: string }> };

/**
 * PATCH /api/organization-members/[id] — changes a member's role. Body: { role }.
 * Only the role column is updatable by API roles, and RLS lets admins update
 * memberships of their own organization except their own row. A database
 * trigger rejects removing the last admin (55000), including when two admins
 * demote each other at once. The change is recorded by the audit trigger.
 */
export const PATCH = withAuth(async ({ supabase, user }, request: Request, { params }: Params) => {
  const id = memberIdSchema.parse((await params).id);
  const { role } = updateMemberRoleSchema.parse(await readJson(request));

  // RLS shows admins every membership of their organizations and others only their own.
  const { data: member, error } = await supabase
    .from("organization_members").select("id, organization_id, user_id").eq("id", id).maybeSingle();
  if (error) throw fromPostgrestError(error, "The member could not be loaded.");
  if (!member) throw new ApiError("not_found", "Member not found.");
  if (member.user_id === user.id) throw new ApiError("forbidden", "You cannot change your own role.");

  const { data: updated, error: updateError } = await supabase
    .from("organization_members").update({ role })
    .eq("id", member.id).eq("organization_id", member.organization_id)
    .select("id, role").maybeSingle();
  if (updateError?.code === "55000") throw new ApiError("conflict", "An organization must keep at least one admin.");
  if (updateError) throw fromPostgrestError(updateError, "The role could not be changed.");
  if (!updated) throw new ApiError("forbidden", "Only organization admins can change member roles.");

  return ok(updated);
});
