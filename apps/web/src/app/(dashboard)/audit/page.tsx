import { ChevronLeft, ChevronRight, ScrollText, ShieldAlert } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { LocalTime } from "@/components/common/local-time";
import { PageHeader } from "@/components/common/page-header";
import { EmptyState, ListSkeleton } from "@/components/common/states";
import { buttonVariants } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { isAdmin, requireAppContext } from "@/features/app/context";
import { listAuditLogs } from "@/features/audit/queries";
import { auditCategories, describeAuditEntry, parseAuditCategory, type AuditTone } from "@/features/audit/view-model";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Audit log" };

const toneClasses: Record<AuditTone, string> = {
  neutral: "bg-muted text-muted-foreground",
  success: "bg-success/12 text-success",
  warning: "bg-warning/18 text-foreground",
  danger: "bg-destructive/12 text-destructive",
};

type AuditSearchParams = { category?: string; page?: string };

export default function AuditLogPage({ searchParams }: { searchParams: Promise<AuditSearchParams> }) {
  return (
    <>
      <PageHeader title="Audit log"
        description="Who changed what in this organization. Entries are written by the database in the same transaction as the change and cannot be edited or deleted." />
      {/* The entries depend on the session and the URL, so they stream in below the static header. */}
      <Suspense fallback={<ListSkeleton rows={6} />}>
        <AuditLogEntries searchParams={searchParams} />
      </Suspense>
    </>
  );
}

async function AuditLogEntries({ searchParams }: { searchParams: Promise<AuditSearchParams> }) {
  const context = await requireAppContext();
  if (!isAdmin(context.role)) {
    return <EmptyState icon={ShieldAlert} title="Admins only" description="Only organization admins can view the audit log." />;
  }

  const params = await searchParams;
  const category = parseAuditCategory(params.category);
  const page = Math.max(1, Number.parseInt(params.page ?? "1", 10) || 1);
  const result = await listAuditLogs(context, { category, page });
  const workspaceNames = new Map(context.workspaces.map((workspace) => [workspace.id, workspace.name]));
  const entries = result.rows.map((row) => describeAuditEntry(row, { currentUserId: context.user.id, workspaceNames }));
  const pages = Math.max(1, Math.ceil(result.total / result.pageSize));
  const hrefFor = (nextPage: number) => {
    const query = new URLSearchParams();
    if (category) query.set("category", category);
    if (nextPage > 1) query.set("page", String(nextPage));
    const text = query.toString();
    return text ? `/audit?${text}` : "/audit";
  };

  return (
    <div className="grid gap-4">
      <form method="get" action="/audit" className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <select name="category" defaultValue={category ?? ""} aria-label="Filter by category" className="h-8 rounded-lg border bg-background px-2.5 text-sm sm:w-56">
          <option value="">All events</option>
          {Object.entries(auditCategories).map(([value, item]) => <option key={value} value={value}>{item.label}</option>)}
        </select>
        <button type="submit" className={buttonVariants({ variant: "outline" })}>Apply</button>
        {category && <Link href="/audit" className={buttonVariants({ variant: "ghost" })}>Reset</Link>}
      </form>

      {entries.length === 0 ? (
        <EmptyState icon={ScrollText} title={category ? "No events in this category" : "No audit events yet"}
          description={category ? "Try another category." : "Uploads, role changes, approvals, and other changes appear here."} />
      ) : (
        <>
          <div className="overflow-hidden rounded-xl border bg-background">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Time</TableHead>
                  <TableHead>Event</TableHead>
                  <TableHead>Target</TableHead>
                  <TableHead className="hidden md:table-cell">Actor</TableHead>
                  <TableHead className="hidden lg:table-cell">Details</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {entries.map((entry) => (
                  <TableRow key={entry.id}>
                    <TableCell className="whitespace-nowrap text-muted-foreground"><LocalTime value={entry.createdAt} /></TableCell>
                    <TableCell>
                      <span className={cn("inline-flex h-6 items-center rounded-full px-2.5 text-xs font-medium", toneClasses[entry.tone])}>{entry.label}</span>
                      <span className="mt-1 block font-mono text-[11px] text-muted-foreground">{entry.action}</span>
                    </TableCell>
                    <TableCell className="max-w-[260px] whitespace-normal">
                      {entry.target.href
                        ? <Link href={entry.target.href} className="font-medium hover:underline"><span className="line-clamp-1">{entry.target.text}</span></Link>
                        : <span className="line-clamp-1 font-medium">{entry.target.text}</span>}
                      <span className="mt-1 block text-xs text-muted-foreground md:hidden">by {entry.actor.text}</span>
                    </TableCell>
                    <TableCell className={cn("hidden md:table-cell", entry.actor.kind === "system" && "text-muted-foreground")}>{entry.actor.text}</TableCell>
                    <TableCell className="hidden min-w-[240px] max-w-[360px] whitespace-normal text-sm text-muted-foreground lg:table-cell">
                      {entry.details.length ? entry.details.map((detail) => <span key={detail} className="block line-clamp-2">{detail}</span>) : "—"}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <div className="flex items-center justify-between text-sm text-muted-foreground">
            <span>{result.total} event{result.total === 1 ? "" : "s"}</span>
            {pages > 1 && (
              <div className="flex items-center gap-2">
                {page > 1 ? <Link href={hrefFor(page - 1)} className={buttonVariants({ variant: "outline", size: "sm" })}><ChevronLeft />Previous</Link> : null}
                <span className="tabular-nums">Page {page} of {pages}</span>
                {page < pages ? <Link href={hrefFor(page + 1)} className={buttonVariants({ variant: "outline", size: "sm" })}>Next<ChevronRight /></Link> : null}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
