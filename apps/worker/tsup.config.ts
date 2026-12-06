import { defineConfig } from "tsup";

/**
 * Bündelt den Worker samt Workspace-Paketen (@gsp/*, als TypeScript-Quellen eingebunden).
 * npm-Abhängigkeiten bleiben extern und werden zur Laufzeit aus node_modules geladen.
 */
export default defineConfig({
  entry: ["src/main.ts"],
  format: ["esm"],
  platform: "node",
  target: "node22",
  outDir: "dist",
  clean: true,
  sourcemap: true,
  splitting: false,
  noExternal: [/^@gsp\//],
});
