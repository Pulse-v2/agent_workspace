import { describe, expect, it } from "vitest";
import { formatDate, formatDateTime, formatDuration, formatRelative, formatTime } from "./format";

const instant = "2026-12-02T21:53:07Z";

describe("date formatting with an explicit time zone", () => {
  it("formats the same instant differently per zone, independent of the runtime zone", () => {
    expect(formatDateTime(instant, "UTC")).toBe("Dec 2, 2026, 9:53 PM");
    expect(formatDateTime(instant, "Europe/Kyiv")).toBe("Dec 2, 2026, 11:53 PM");
    expect(formatTime(instant, "UTC")).toBe("09:53:07 PM");
    expect(formatTime(instant, "Europe/Kyiv")).toBe("11:53:07 PM");
  });

  it("can move the calendar date across midnight", () => {
    expect(formatDate("2026-12-02T23:30:00Z", "UTC")).toBe("Dec 2, 2026");
    expect(formatDate("2026-12-02T23:30:00Z", "Europe/Kyiv")).toBe("Dec 3, 2026");
  });
});

describe("time-dependent formatting with an explicit now", () => {
  const now = Date.parse(instant);

  it("formats relative times", () => {
    expect(formatRelative(instant, now)).toBe("just now");
    expect(formatRelative("2026-12-02T21:40:07Z", now)).toBe("13m ago");
    expect(formatRelative("2026-12-02T18:53:07Z", now)).toBe("3h ago");
    expect(formatRelative("2026-11-29T21:53:07Z", now)).toBe("3d ago");
    expect(formatRelative("2026-10-01T23:30:00Z", now, "Europe/Kyiv")).toBe("Oct 2, 2026");
  });

  it("measures an open interval to now", () => {
    expect(formatDuration("2026-12-02T21:52:00Z", null, now)).toBe("1m 7s");
    expect(formatDuration("2026-12-02T21:52:00Z", "2026-12-02T21:52:30Z", now)).toBe("30s");
    expect(formatDuration(null, null, now)).toBe("—");
  });
});
