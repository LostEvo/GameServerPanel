import { describe, expect, it } from "vitest";
import {
  decodeTask,
  encodeTaskPayload,
  nextScheduleRun,
  scheduleCronSchema,
  taskInputSchema,
  upcomingScheduleRuns,
} from "./schedules";

const daily = { minute: "0", hour: "4", dayOfMonth: "*", month: "*", dayOfWeek: "*" };

describe("Zeitpläne", () => {
  it("rechnet in Europe/Berlin, auch über die Zeitumstellung", () => {
    // 4:00 Uhr Berlin im Winter = 3:00 UTC
    expect(nextScheduleRun(daily, new Date("2026-12-08T10:00:00Z"))?.toISOString()).toBe(
      "2026-12-09T03:00:00.000Z",
    );
    // Sommerzeit: 4:00 Uhr Berlin = 2:00 UTC
    expect(nextScheduleRun(daily, new Date("2026-07-01T10:00:00Z"))?.toISOString()).toBe(
      "2026-07-02T02:00:00.000Z",
    );
  });

  it("liefert die nächsten Termine ab dem nächsten Zeitpunkt", () => {
    const runs = upcomingScheduleRuns(
      { ...daily, minute: "*/30", hour: "*" },
      new Date("2026-12-08T10:00:00Z"),
      3,
    );
    expect(runs.map((run) => run.toISOString())).toEqual([
      "2026-12-08T10:30:00.000Z",
      "2026-12-08T11:00:00.000Z",
      "2026-12-08T11:30:00.000Z",
    ]);
  });

  it("lehnt ungültige Felder ab", () => {
    expect(scheduleCronSchema.safeParse(daily).success).toBe(true);
    expect(scheduleCronSchema.safeParse({ ...daily, dayOfWeek: "MON-FRI" }).success).toBe(true);
    expect(scheduleCronSchema.safeParse({ ...daily, minute: "61" }).success).toBe(false);
    expect(scheduleCronSchema.safeParse({ ...daily, minute: "H" }).success).toBe(false);
    expect(scheduleCronSchema.safeParse({ ...daily, hour: "4 * *" }).success).toBe(false);
    expect(scheduleCronSchema.safeParse({ ...daily, minute: "" }).success).toBe(false);
  });

  it("speichert Aufgaben als Text und liest sie zurück", () => {
    const backup = taskInputSchema.parse({ action: "backup", backup: { ignore: ["*.log"], targetId: null } });
    expect(decodeTask("backup", encodeTaskPayload(backup))).toEqual(backup);
    expect(decodeTask("power", "restart")).toEqual({ action: "power", power: "restart" });
    expect(decodeTask("power", "explode")).toBeNull();
    expect(decodeTask("command", "say hi")).toEqual({ action: "command", command: "say hi" });
    expect(taskInputSchema.safeParse({ action: "command", command: "a\nb" }).success).toBe(false);
    expect(decodeTask("backup", "{kaputt")).toBeNull();
  });
});
