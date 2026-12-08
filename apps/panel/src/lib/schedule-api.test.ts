import { describe, expect, it } from "vitest";
import { apiScheduleSchema, apiTaskSchema, apiTaskSettings } from "./schedule-api";

describe("API-Rümpfe für Zeitpläne", () => {
  it("füllt Standardwerte und prüft den Cron-Ausdruck", () => {
    const cron = { minute: "0", hour: "4", dayOfMonth: "*", month: "*", dayOfWeek: "*" };
    expect(apiScheduleSchema.parse({ name: "Nachts", cron })).toEqual({
      name: "Nachts",
      cron,
      enabled: true,
      onlyWhenOnline: false,
    });
    expect(
      apiScheduleSchema.safeParse({ name: "x", cron: { ...cron, dayOfMonth: "31", month: "2" } }).success,
    ).toBe(false);
  });

  it("liest Aufgaben aller Arten", () => {
    expect(
      apiTaskSettings(apiTaskSchema.parse({ action: "command", command: "say hi", timeOffset: 30 })),
    ).toEqual({
      task: { action: "command", command: "say hi" },
      timeOffset: 30,
      continueOnFailure: false,
    });
    expect(apiTaskSettings(apiTaskSchema.parse({ action: "power", power: "restart" })).task).toEqual({
      action: "power",
      power: "restart",
    });
    expect(apiTaskSettings(apiTaskSchema.parse({ action: "backup" })).task).toEqual({
      action: "backup",
      backup: { ignore: [], targetId: null },
    });
    expect(
      apiTaskSettings(apiTaskSchema.parse({ action: "backup", backup: { ignore: ["*.log", "*.log"] } })).task,
    ).toEqual({ action: "backup", backup: { ignore: ["*.log"], targetId: null } });
  });

  it("lehnt ungültige Aufgaben ab", () => {
    expect(apiTaskSchema.safeParse({ action: "command", command: "a\nb" }).success).toBe(false);
    expect(apiTaskSchema.safeParse({ action: "power", power: "explode" }).success).toBe(false);
    expect(apiTaskSchema.safeParse({ action: "command", command: "x", timeOffset: 901 }).success).toBe(false);
    expect(apiTaskSchema.safeParse({ action: "sleep" }).success).toBe(false);
  });
});
