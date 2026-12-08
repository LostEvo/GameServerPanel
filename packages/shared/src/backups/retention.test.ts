import { describe, expect, it } from "vitest";
import { backupsToPrune, oldestRotatable, parseBackupIgnore } from "./retention";

const now = new Date("2026-12-08T12:00:00Z");
const day = 24 * 60 * 60 * 1000;
const backup = (id: string, ageDays: number, extra: { locked?: boolean; successful?: boolean } = {}) => ({
  id,
  createdAt: new Date(now.getTime() - ageDays * day),
  locked: extra.locked ?? false,
  successful: extra.successful ?? true,
});

describe("Aufbewahrung", () => {
  const list = [
    backup("a", 1),
    backup("b", 2),
    backup("c", 3, { locked: true }),
    backup("d", 4),
    backup("e", 5, { successful: false }),
  ];

  it("hält höchstens count freie, erfolgreiche Backups", () => {
    expect(backupsToPrune(list, { count: 2, days: null }, now)).toEqual(["d"]);
    expect(backupsToPrune(list, { count: 1, days: null }, now)).toEqual(["d", "b"]);
    expect(backupsToPrune(list, { count: null, days: null }, now)).toEqual([]);
  });

  it("löscht zu alte Backups, behält aber immer das neueste", () => {
    expect(backupsToPrune(list, { count: null, days: 2 }, now)).toEqual(["d"]);
    expect(backupsToPrune([backup("x", 30), backup("y", 40)], { count: null, days: 7 }, now)).toEqual(["y"]);
  });

  it("rotiert das älteste freie, erfolgreiche Backup", () => {
    expect(oldestRotatable(list)).toBe("d");
    expect(oldestRotatable([backup("c", 3, { locked: true })])).toBeNull();
  });
});

describe("Ausnahmen", () => {
  it("liest eine Ausnahme pro Zeile ohne Kommentare und Doppelte", () => {
    expect(parseBackupIgnore("# Logs\n*.log\n\n  cache/  \n*.log\r\n")).toEqual(["*.log", "cache/"]);
  });

  it("lehnt zu viele oder zu lange Zeilen ab", () => {
    expect(parseBackupIgnore(Array.from({ length: 101 }, (_, i) => `f${i}`).join("\n"))).toBeNull();
    expect(parseBackupIgnore("x".repeat(256))).toBeNull();
  });
});
