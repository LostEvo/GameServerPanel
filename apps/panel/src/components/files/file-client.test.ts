import { describe, expect, it } from "vitest";
import { baseName, joinPath, parentPath, resolvePath } from "./file-client";
import { languageForFile } from "./languages";

describe("Pfad-Helfer", () => {
  it("verbindet und zerlegt Pfade", () => {
    expect(joinPath("/", "server.cfg")).toBe("/server.cfg");
    expect(joinPath("/cfg/", "server.cfg")).toBe("/cfg/server.cfg");
    expect(parentPath("/cfg/server.cfg")).toBe("/cfg");
    expect(parentPath("/server.cfg")).toBe("/");
    expect(parentPath("/")).toBe("/");
    expect(baseName("/cfg/server.cfg")).toBe("server.cfg");
  });

  it("löst Zielordner auf und verhindert den Weg nach oben", () => {
    expect(resolvePath("/garrysmod/addons", "../maps")).toBe("/garrysmod/maps");
    expect(resolvePath("/garrysmod", "/plugins/")).toBe("/plugins");
    expect(resolvePath("/a", "./b//c")).toBe("/a/b/c");
    expect(resolvePath("/a", "..")).toBe("/");
    expect(resolvePath("/", "..")).toBeNull();
    expect(resolvePath("/a", "../../etc")).toBeNull();
  });
});

describe("languageForFile", () => {
  it("erkennt Sprachen an Endung und Namen", () => {
    expect(languageForFile("server.properties")).toBe("properties");
    expect(languageForFile("server.cfg")).toBe("properties");
    expect(languageForFile("config.YML")).toBe("yaml");
    expect(languageForFile("init.lua")).toBe("lua");
    expect(languageForFile("Dockerfile")).toBe("dockerfile");
    expect(languageForFile(".env")).toBe("properties");
    expect(languageForFile("README")).toBe("text");
    expect(languageForFile("archive.unknown")).toBe("text");
  });
});
