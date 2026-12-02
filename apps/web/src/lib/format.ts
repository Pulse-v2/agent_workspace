// Date formatters take an explicit time zone. Server output must not depend on the
// server's zone (UTC on Vercel), so UI code renders dates through <LocalTime>,
// which formats in UTC during hydration and in the browser's zone afterwards.
const formatters = new Map<string, Intl.DateTimeFormat>();

function dateFormatter(kind: "datetime" | "date" | "time", timeZone: string | undefined) {
  const key = `${kind}|${timeZone ?? ""}`;
  let formatter = formatters.get(key);
  if (!formatter) {
    const options: Intl.DateTimeFormatOptions =
      kind === "datetime" ? { dateStyle: "medium", timeStyle: "short" }
        : kind === "date" ? { dateStyle: "medium" }
          : { hour: "2-digit", minute: "2-digit", second: "2-digit" };
    formatter = new Intl.DateTimeFormat("en-US", { ...options, timeZone });
    formatters.set(key, formatter);
  }
  return formatter;
}

const integer = new Intl.NumberFormat("en-US");
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });

/** `timeZone` undefined means the runtime's zone: only use that in the browser after hydration. */
export const formatDateTime = (value: string | Date, timeZone?: string) => dateFormatter("datetime", timeZone).format(new Date(value));
export const formatDate = (value: string | Date, timeZone?: string) => dateFormatter("date", timeZone).format(new Date(value));
export const formatTime = (value: string | Date, timeZone?: string) => dateFormatter("time", timeZone).format(new Date(value));
export const formatInteger = (value: number) => integer.format(value);
export const formatCompact = (value: number) => compact.format(value);

/** Estimated cost; always labelled as an estimate in the UI. */
export function formatCost(value: number | string | null | undefined) {
  const amount = Number(value ?? 0);
  if (amount === 0) return "$0.00";
  if (amount < 0.01) return `$${amount.toFixed(4)}`;
  return `$${amount.toFixed(2)}`;
}

export function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatDuration(start: string | null, end: string | null, now: number = Date.now()) {
  if (!start) return "—";
  const ms = (end ? new Date(end).getTime() : now) - new Date(start).getTime();
  if (ms < 1000) return `${Math.max(0, ms)} ms`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes}m ${seconds % 60}s` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export function formatRelative(value: string | Date, now: number = Date.now(), timeZone?: string) {
  const diff = now - new Date(value).getTime();
  const minutes = Math.round(diff / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  return days < 30 ? `${days}d ago` : formatDate(value, timeZone);
}
