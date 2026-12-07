import { describe, expect, it } from "vitest";
import { checkRules, parseRules, phpRegexToJs, stringifyRules, validateVariableValue } from "./rules";

describe("parseRules", () => {
  it("zerlegt Text- und Listenform", () => {
    expect(parseRules("required|string|max:20")).toEqual([
      { name: "required", args: [] },
      { name: "string", args: [] },
      { name: "max", args: ["20"] },
    ]);
    expect(parseRules(["nullable", "in:a,b"])).toEqual([
      { name: "nullable", args: [] },
      { name: "in", args: ["a", "b"] },
    ]);
  });

  it("trennt nicht innerhalb eines Regex-Musters", () => {
    const rules = parseRules("required|regex:/^(true|false)$/|max:5");
    expect(rules).toEqual([
      { name: "required", args: [] },
      { name: "regex", args: ["/^(true|false)$/"] },
      { name: "max", args: ["5"] },
    ]);
    expect(parseRules("regex:/^a,b$/")[0]?.args).toEqual(["/^a,b$/"]);
  });

  it("schreibt Regeln zurück", () => {
    expect(stringifyRules(parseRules(["required", "between:1,5"]))).toBe("required|between:1,5");
  });
});

describe("phpRegexToJs", () => {
  it("übernimmt Muster und Flags", () => {
    expect(phpRegexToJs("/^[a-z]+$/i")?.test("ABC")).toBe(true);
    expect(phpRegexToJs("#^\\d+$#")?.test("123")).toBe(true);
    expect(phpRegexToJs("/a/x")).toBeNull();
    expect(phpRegexToJs("/[/")).toBeNull();
  });
});

describe("checkRules", () => {
  it("meldet unbekannte und fehlerhafte Regeln", () => {
    expect(checkRules("required|string|max:20")).toEqual({ unknown: [], invalid: [] });
    expect(checkRules("required|date|max:abc|regex:/[/")).toEqual({
      unknown: ["date"],
      invalid: ["max:abc", "regex:/[/"],
    });
  });
});

describe("validateVariableValue", () => {
  it("behandelt leere Werte wie Laravel mit nullable", () => {
    expect(validateVariableValue("", "nullable|string|max:5")).toBeNull();
    expect(validateVariableValue("", "string|max:5")).toBeNull();
    expect(validateVariableValue("", "required|string")).toEqual({ key: "required", params: {} });
  });

  it("vergleicht Länge bei Text und Wert bei Zahlen", () => {
    expect(validateVariableValue("abcdef", "string|max:5")).toEqual({ key: "maxString", params: { max: 5 } });
    expect(validateVariableValue("50", "integer|max:5")).toEqual({ key: "maxNumber", params: { max: 5 } });
    expect(validateVariableValue("4", "integer|between:1,5")).toBeNull();
    expect(validateVariableValue("1.5", "integer")).toEqual({ key: "integer", params: {} });
    expect(validateVariableValue("1.5", "numeric|min:2")).toEqual({ key: "minNumber", params: { min: 2 } });
  });

  it("prüft Auswahl, Muster und Formate", () => {
    expect(validateVariableValue("vanilla", "required|in:vanilla,paper")).toBeNull();
    expect(validateVariableValue("forge", "required|in:vanilla,paper")).toEqual({
      key: "in",
      params: { values: "vanilla, paper" },
    });
    expect(validateVariableValue("server.jar", "regex:/^([\\w\\d._-]+)(\\.jar)$/")).toBeNull();
    expect(validateVariableValue("server.zip", "regex:/^([\\w\\d._-]+)(\\.jar)$/")).toEqual({
      key: "regex",
      params: {},
    });
    expect(validateVariableValue("gm_flatgrass", "alpha_dash")).toBeNull();
    expect(validateVariableValue("gm flatgrass", "alpha_dash")).toEqual({ key: "alphaDash", params: {} });
    expect(validateVariableValue("1", "boolean")).toBeNull();
    expect(validateVariableValue("ja", "boolean")).toEqual({ key: "boolean", params: {} });
    expect(validateVariableValue("https://example.com/a.zip", "url")).toBeNull();
    expect(validateVariableValue("::1", "ip")).toBeNull();
    expect(validateVariableValue("1234", "digits:4")).toBeNull();
  });

  it("übergeht unbekannte Regeln", () => {
    expect(validateVariableValue("x", "date")).toBeNull();
  });
});
