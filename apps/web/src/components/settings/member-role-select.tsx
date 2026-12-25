"use client";

import { organizationRoles, type OrganizationRole } from "@ai-agent/shared";
import { useMutation } from "@tanstack/react-query";
import { LoaderCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiFetch, errorMessage } from "@/lib/api/client";

/** Role picker for one member. The API and RLS decide whether the change is allowed. */
export function MemberRoleSelect({ memberId, label, role }: { memberId: string; label: string; role: OrganizationRole }) {
  const router = useRouter();
  const [value, setValue] = useState<OrganizationRole>(role);
  const mutation = useMutation({
    mutationFn: (next: OrganizationRole) =>
      apiFetch<{ id: string; role: OrganizationRole }>(`/api/organization-members/${memberId}`, { method: "PATCH", json: { role: next } }),
    onSuccess: () => router.refresh(),
    onError: () => setValue(role),
  });

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex items-center gap-2">
        {mutation.isPending && <LoaderCircle className="size-3.5 animate-spin text-muted-foreground" aria-hidden />}
        <select
          aria-label={`Role of ${label}`}
          value={value}
          disabled={mutation.isPending}
          onChange={(event) => {
            const next = event.target.value as OrganizationRole;
            setValue(next);
            mutation.mutate(next);
          }}
          className="h-8 rounded-lg border bg-background px-2.5 text-sm capitalize"
        >
          {organizationRoles.map((option) => <option key={option} value={option}>{option}</option>)}
        </select>
      </div>
      {mutation.isError && <p role="alert" className="text-xs text-destructive">{errorMessage(mutation.error)}</p>}
    </div>
  );
}
