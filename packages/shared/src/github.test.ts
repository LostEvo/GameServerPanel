import { describe, expect, it } from "vitest";
import { gitRepoInputSchema, normalizeGitPath, parseGitHubRepository } from "./github";

describe("parseGitHubRepository", () => {
  it("erkennt die üblichen Schreibweisen", () => {
    expect(parseGitHubRepository("lostevo/mein-addon")).toEqual({ repository: "lostevo/mein-addon" });
    expect(parseGitHubRepository("https://github.com/lostevo/mein-addon.git")).toEqual({
      repository: "lostevo/mein-addon",
    });
    expect(parseGitHubRepository("github.com/lostevo/mein-addon/")).toEqual({
      repository: "lostevo/mein-addon",
    });
    expect(parseGitHubRepository("git@github.com:lostevo/mein-addon.git")).toEqual({
      repository: "lostevo/mein-addon",
    });
    expect(parseGitHubRepository("https://github.com/lostevo/mein-addon/tree/release/1.x")).toEqual({
      repository: "lostevo/mein-addon",
      branch: "release/1.x",
    });
  });

  it("lehnt fremde oder kaputte Angaben ab", () => {
    for (const input of [
      "",
      "lostevo",
      "https://gitlab.com/a/b",
      "a/b/blob/main/x",
      "-a/b",
      "a/..",
      "a/b c",
    ]) {
      expect(parseGitHubRepository(input), input).toBeNull();
    }
  });
});

describe("normalizeGitPath", () => {
  it("bildet relative Pfade", () => {
    expect(normalizeGitPath("/garrysmod/addons/x/")).toBe("garrysmod/addons/x");
    expect(normalizeGitPath("a\\b")).toBe("a/b");
  });

  it("lehnt Wurzel und Ausbrüche ab", () => {
    for (const input of ["/", "", ".", "a/../b", "../x", "a/./b"]) {
      expect(normalizeGitPath(input), input).toBeNull();
    }
  });
});

describe("gitRepoInputSchema", () => {
  it("übernimmt den Branch aus der Adresse", () => {
    const result = gitRepoInputSchema.parse({
      repository: "https://github.com/lostevo/addon/tree/dev",
      branch: "",
      path: "/addons/x",
      token: "",
      clean: false,
    });
    expect(result).toEqual({
      repository: "lostevo/addon",
      branch: "dev",
      path: "addons/x",
      token: "",
      clean: false,
    });
  });

  it("meldet Fehler am richtigen Feld", () => {
    const result = gitRepoInputSchema.safeParse({
      repository: "lostevo/addon",
      branch: "",
      path: "../etc",
      token: "",
      clean: true,
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]).toMatchObject({ path: ["path"], message: "validation.githubPath" });
  });
});
