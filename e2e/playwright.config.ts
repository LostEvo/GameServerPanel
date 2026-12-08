import { defineConfig, devices } from "@playwright/test";
import { E2E_UPDATE_DIR } from "./tests/update-dir";

/**
 * Browser-Tests gegen ein laufendes Panel mit leerer Datenbank (Migrationen und Seed angewendet).
 * Ohne E2E_BASE_URL startet Playwright das gebaute Panel selbst (`pnpm --filter @gsp/panel start`).
 * Anleitung: e2e/README.md
 */
const baseURL = process.env.E2E_BASE_URL ?? "http://localhost:3000";
const ci = Boolean(process.env.CI);

export default defineConfig({
  testDir: "./tests",
  // Die Tests teilen sich eine Datenbank; nacheinander bleiben sie unabhängig von der Reihenfolge stabil.
  workers: 1,
  fullyParallel: false,
  forbidOnly: ci,
  retries: ci ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: ci ? [["github"], ["html", { open: "never" }]] : [["list"]],
  use: {
    baseURL,
    locale: "de-DE",
    timezoneId: "Europe/Berlin",
    trace: ci ? "retain-on-failure" : "off",
    screenshot: "only-on-failure",
  },
  projects: [
    // Meldet den Admin einmal an; die Tests übernehmen die Sitzung (schont das Login-Rate-Limit).
    { name: "setup", testMatch: /\.setup\.ts$/ },
    { name: "chromium", use: { ...devices["Desktop Chrome"] }, dependencies: ["setup"] },
  ],
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        command: "pnpm --filter @gsp/panel start",
        url: `${baseURL}/api/health`,
        reuseExistingServer: !ci,
        timeout: 120_000,
        stdout: "pipe",
        // Austauschordner von deploy/update.sh; den Inhalt legt updates.spec.ts an
        env: { ...process.env, UPDATE_DIR: E2E_UPDATE_DIR },
      },
});
