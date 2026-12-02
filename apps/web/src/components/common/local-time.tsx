"use client";

import { useHydrated } from "@/hooks/use-hydrated";
import { formatDate, formatDateTime, formatDuration, formatRelative, formatTime } from "@/lib/format";

type Variant = "datetime" | "date" | "time" | "relative";

function format(value: string | Date, variant: Variant, timeZone?: string) {
  switch (variant) {
    case "datetime": return formatDateTime(value, timeZone);
    case "date": return formatDate(value, timeZone);
    case "time": return formatTime(value, timeZone);
    case "relative": return formatRelative(value, Date.now(), timeZone);
  }
}

/**
 * Renders a timestamp in the viewer's time zone. The server and the hydration pass
 * render a deterministic UTC value; the browser's zone is applied right after
 * hydration, so the server HTML never mismatches the first client render.
 */
export function LocalTime({ value, variant = "datetime" }: { value: string | Date; variant?: Variant }) {
  const hydrated = useHydrated();
  const iso = new Date(value).toISOString();
  if (!hydrated) {
    // Relative text depends on the current time, so it is not rendered until hydration.
    const text = variant === "relative" ? formatDate(value, "UTC") : `${format(value, variant, "UTC")} UTC`;
    return <time dateTime={iso}>{text}</time>;
  }
  return <time dateTime={iso} title={formatDateTime(value)}>{format(value, variant)}</time>;
}

/** Elapsed time; an open interval (end = null) is measured to "now" only after hydration. */
export function LiveDuration({ start, end }: { start: string | null; end: string | null }) {
  const hydrated = useHydrated();
  if (!end && !hydrated) return <>—</>;
  return <>{formatDuration(start, end)}</>;
}
