# syntax=docker/dockerfile:1
# Content Studio worker (BullMQ + LangGraph pipeline). Build context: content-studio/
#   docker build -f apps/worker/Dockerfile -t content-studio-worker .

FROM node:22-alpine AS base
# Prisma's query engine needs OpenSSL on Alpine (musl).
RUN apk add --no-cache openssl
WORKDIR /app

# ── deps: install the whole workspace from the lockfile ──────────────────────
FROM base AS deps
COPY package.json package-lock.json .npmrc ./
COPY packages/shared/package.json packages/shared/
COPY packages/db/package.json packages/db/
COPY packages/pipeline/package.json packages/pipeline/
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/web/package.json apps/web/
# @studio/db's postinstall runs `prisma generate`, so the schema must be present.
COPY packages/db/prisma packages/db/prisma
RUN npm ci --no-audit --no-fund

# ── build: compile the worker (tsup bundles the @studio/* workspace sources) ─
FROM deps AS build
COPY tsconfig.base.json ./
COPY packages packages
COPY apps/worker apps/worker
RUN npx prisma generate --schema packages/db/prisma/schema.prisma \
 && npm run build -w @studio/worker

# ── runtime ──────────────────────────────────────────────────────────────────
FROM base AS runtime
ENV NODE_ENV=production
COPY --from=build --chown=node:node /app /app
USER node
WORKDIR /app/apps/worker
CMD ["node", "dist/index.js"]
