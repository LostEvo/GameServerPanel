import { describe, expect, it } from "vitest";
import de from "../../messages/de.json";
import en from "../../messages/en.json";
import { icuPlaceholders as placeholders } from "../i18n/icu-placeholders";
import {
  ACTIVITY_EVENTS,
  ACTIVITY_PARAMS,
  ACTIVITY_VALUE_MAX_LENGTH,
  activityDetails,
  activityGroupPrefixes,
  activityGroups,
  activityMessageKey,
  activityValues,
  parseActivityGroup,
} from "./activity-events";

describe("Aktivitätsereignisse", () => {
  it("haben in beiden Sprachen einen Text mit genau den bekannten Platzhaltern", () => {
    for (const messages of [de, en]) {
      const events = messages.activity.events as Record<string, string>;
      for (const event of ACTIVITY_EVENTS) {
        const text = events[activityMessageKey(event)];
        expect(text, event).toBeTypeOf("string");
        expect(placeholders(text ?? ""), event).toEqual([...(ACTIVITY_PARAMS[event] ?? [])].sort());
      }
      expect(Object.keys(events).length).toBe(ACTIVITY_EVENTS.length);
    }
  });

  it("decken jedes Ereignis mit mindestens einer Gruppe pro Ansicht ab", () => {
    for (const view of ["server", "account", "admin"] as const) {
      for (const group of activityGroups(view)) {
        const prefixes = activityGroupPrefixes(view, group);
        expect(ACTIVITY_EVENTS.some((event) => prefixes.some((prefix) => event.startsWith(prefix)))).toBe(
          true,
        );
      }
    }
    expect(parseActivityGroup("server", "files")).toBe("files");
    expect(parseActivityGroup("server", "admin")).toBeNull();
    expect(parseActivityGroup("admin", undefined)).toBeNull();
  });

  it("setzt Werte robust ein", () => {
    expect(activityValues("server:file.delete", { count: "3" })).toEqual({ count: 3 });
    expect(activityValues("server:file.delete", {})).toEqual({ count: 0 });
    expect(activityValues("server:install.completed", { reinstall: true })).toEqual({ reinstall: "true" });
    expect(activityValues("admin:user.2fa.reset", { userId: "u1" }, { user: "max" })).toEqual({
      user: "max",
    });
    expect(activityValues("auth:logout", { anything: "x" })).toEqual({});
    const long = activityValues("server:console.command", { command: "x".repeat(500) });
    expect(String(long.command)).toHaveLength(ACTIVITY_VALUE_MAX_LENGTH);
  });

  it("blendet IDs in den Details aus", () => {
    expect(
      activityDetails({ userId: "u1", uuid: "x", path: "/a", files: ["/a", "/b"], force: false, empty: "" }),
    ).toEqual([
      { key: "path", value: "/a" },
      { key: "files", value: "/a\n/b" },
      { key: "force", value: "false" },
    ]);
  });
});
