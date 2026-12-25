import { organizationRoles } from "@ai-agent/shared";
import { z } from "zod";

export const memberIdSchema = z.guid();

export const updateMemberRoleSchema = z.object({
  role: z.enum(organizationRoles),
});
