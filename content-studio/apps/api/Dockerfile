# syntax=docker/dockerfile:1
# Content Studio API (Fastify). Build context: content-studio/
#   docker build -f apps/api/Dockerfile -t content-studio-api .
# The same image runs `prisma migrate deploy` for the compose `migrate` service.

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

# ── build: compile the API (tsup bundles the @studio/* workspace sources) ────
FROM deps AS build
COPY tsconfig.base.json ./
COPY packages packages
COPY apps/api apps/api
# Explicit generate: don't depend on npm running install scripts.
RUN npx prisma generate --schema packages/db/prisma/schema.prisma \
 && npm run build -w @studio/api

# ── runtime ──────────────────────────────────────────────────────────────────
FROM base AS runtime
ENV NODE_ENV=production
COPY --from=build --chown=node:node /app /app
USER node
EXPOSE 4000
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.API_PORT||4000)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
WORKDIR /app/apps/api
CMD ["node", "dist/index.js"]
