import { resolve } from "node:path";
import { config } from "dotenv";
import { defineConfig } from "prisma/config";

// Die .env liegt im Wurzelverzeichnis des Monorepos; eine lokale packages/db/.env hat Vorrang.
config({
  path: [resolve(import.meta.dirname, ".env"), resolve(import.meta.dirname, "../../.env")],
  quiet: true,
});

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
    seed: "tsx prisma/seed.ts",
  },
  datasource: {
    // `prisma generate` braucht keine Verbindung; Migrationen und Seed brechen ohne DATABASE_URL mit einer klaren Meldung ab.
    url: process.env.DATABASE_URL ?? "mysql://unset:unset@localhost:3306/unset",
  },
});
