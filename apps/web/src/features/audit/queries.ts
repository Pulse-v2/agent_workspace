import type { AppContext } from "@/features/app/context";
import { auditCategories, type AuditCategory, type AuditLogRow } from "./view-model";

/** RLS returns audit entries to organization admins only; other roles get an empty page. */
export async function listAuditLogs(context: AppContext, options: { category?: AuditCategory; page?: number; pageSize?: number } = {}) {
  const page = Math.max(1, options.page ?? 1);
  const pageSize = options.pageSize ?? 50;
  let query = context.supabase.from("audit_logs")
    .select("id, action, entity_type, entity_id, user_id, metadata, created_at", { count: "exact" })
    .eq("organization_id", context.organization.id)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .range((page - 1) * pageSize, page * pageSize - 1);
  if (options.category) query = query.in("entity_type", [...auditCategories[options.category].entityTypes]);
  const { data, count, error } = await query;
  if (error) throw new Error("The audit log could not be loaded.");
  return { rows: (data ?? []) as AuditLogRow[], total: count ?? 0, page, pageSize };
}
