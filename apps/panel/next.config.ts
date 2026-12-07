import path from "node:path";
import { loadEnvConfig } from "@next/env";
import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";
import pkg from "./package.json" with { type: "json" };

// Eine gemeinsame .env im Wurzelverzeichnis des Monorepos für Panel, Worker und Prisma.
const monorepoRoot = path.join(import.meta.dirname, "../..");
// forceReload, weil Next zuvor bereits apps/panel ohne .env geladen und das Ergebnis zwischengespeichert hat.
loadEnvConfig(monorepoRoot, process.env.NODE_ENV !== "production", console, true);

const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
];

const config: NextConfig = {
  output: "standalone",
  outputFileTracingRoot: monorepoRoot,
  reactStrictMode: true,
  poweredByHeader: false,
  typedRoutes: true,
  experimental: {
    // forbidden() / unauthorized() für fehlende Rechte
    authInterrupts: true,
    // Egg-Import: Dateien bis 1 MiB plus Formular-Overhead
    serverActions: { bodySizeLimit: "2mb" },
  },
  transpilePackages: ["@gsp/shared", "@gsp/db"],
  serverExternalPackages: ["@node-rs/argon2", "@prisma/adapter-mariadb", "mariadb", "ioredis", "nodemailer"],
  env: {
    NEXT_PUBLIC_APP_VERSION: pkg.version,
  },
  headers() {
    return Promise.resolve([{ source: "/:path*", headers: securityHeaders }]);
  },
};

export default withNextIntl(config);
