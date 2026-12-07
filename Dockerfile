# syntax=docker/dockerfile:1.7
# Images für Panel, Worker und Migrationen aus einem Build.
#   docker build --target panel   -t gsp-panel .
#   docker build --target worker  -t gsp-worker .
#   docker build --target migrate -t gsp-migrate .
# Üblicherweise baut deploy/docker-compose.yml alle drei.

ARG NODE_IMAGE=node:22-bookworm-slim

FROM ${NODE_IMAGE} AS base
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    NEXT_TELEMETRY_DISABLED=1 \
    TURBO_TELEMETRY_DISABLED=1 \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0
# OpenSSL: Prisma wählt danach die passende Migrations-Engine (nur nachinstallieren, wenn das Image es nicht hat)
RUN if ! command -v openssl >/dev/null; then \
      apt-get update \
      && apt-get install -y --no-install-recommends openssl ca-certificates \
      && rm -rf /var/lib/apt/lists/*; \
    fi \
 && corepack enable
WORKDIR /app

# ── Abhängigkeiten: nur die Manifeste, damit der Layer-Cache bei Code-Änderungen greift ──
FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/panel/package.json apps/panel/
COPY apps/worker/package.json apps/worker/
COPY packages/config/package.json packages/config/
COPY packages/db/package.json packages/db/
COPY packages/shared/package.json packages/shared/
COPY e2e/package.json e2e/
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile

# ── Build ──
FROM deps AS build
COPY . .
RUN mkdir -p apps/panel/public \
 && pnpm --filter @gsp/db generate \
 && pnpm --filter @gsp/panel build \
 && pnpm --filter @gsp/worker build
# Eigenständige Verzeichnisse mit Produktions-Abhängigkeiten für Worker und Migrationen
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm deploy --legacy --filter @gsp/worker --prod /out/worker \
 && cp -r apps/worker/dist /out/worker/dist \
 && pnpm deploy --legacy --filter @gsp/db /out/migrate \
 && cd /out/migrate && ./node_modules/.bin/prisma generate

# ── Panel (Next.js standalone) ──
FROM ${NODE_IMAGE} AS panel
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0
WORKDIR /app
COPY --from=build --chown=node:node /app/apps/panel/.next/standalone ./
COPY --from=build --chown=node:node /app/apps/panel/.next/static ./apps/panel/.next/static
COPY --from=build --chown=node:node /app/apps/panel/public ./apps/panel/public
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "apps/panel/server.js"]

# ── Worker ──
FROM ${NODE_IMAGE} AS worker
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /out/worker ./
USER node
CMD ["node", "--enable-source-maps", "dist/main.js"]

# ── Migrationen und Seed (läuft vor Panel und Worker und beendet sich) ──
FROM ${NODE_IMAGE} AS migrate
ENV NODE_ENV=production \
    PATH=/app/node_modules/.bin:$PATH
RUN if ! command -v openssl >/dev/null; then \
      apt-get update \
      && apt-get install -y --no-install-recommends openssl ca-certificates \
      && rm -rf /var/lib/apt/lists/*; \
    fi
WORKDIR /app
COPY --from=build --chown=node:node /out/migrate ./
USER node
CMD ["sh", "-c", "prisma migrate deploy && prisma db seed"]
