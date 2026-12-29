# syntax=docker/dockerfile:1
# Content Studio web (Next.js). Build context: content-studio/
#   docker build -f apps/web/Dockerfile -t content-studio-web .
# PUBLIC_API_URL / API_INTERNAL_URL are read at request time (see src/lib/config.ts),
# so one image works in any environment; nothing is baked in at build time.

FROM node:22-alpine AS base
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

# ── deps: install the whole workspace from the lockfile ──────────────────────
FROM base AS deps
RUN apk add --no-cache openssl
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

# ── build ────────────────────────────────────────────────────────────────────
FROM deps AS build
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/web apps/web
# Placeholder so config validation passes if Next evaluates a page at build time;
# the real values come from the container environment at runtime.
RUN PUBLIC_API_URL=http://localhost:4000 npm run build -w @studio/web

# ── runtime ──────────────────────────────────────────────────────────────────
FROM base AS runtime
ENV NODE_ENV=production
COPY --from=build --chown=node:node /app /app
USER node
EXPOSE 3000
WORKDIR /app/apps/web
CMD ["node", "/app/node_modules/next/dist/bin/next", "start"]
