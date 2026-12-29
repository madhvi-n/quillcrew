# syntax=docker/dockerfile:1
# Content Studio backend for Render: the API and the worker in one container (Render's free tier has
# no background workers), with the prompts baked in. Build context: the REPO ROOT (it needs prompts/).
#   docker build -f content-studio/deploy/backend.Dockerfile -t quillcrew-backend .
# Built and pushed to GHCR by .github/workflows/deploy-backend.yml on every v*.*.* tag.

FROM node:22-alpine AS base
# Prisma's query engine needs OpenSSL on Alpine (musl).
RUN apk add --no-cache openssl
WORKDIR /app

# ── deps: install the whole workspace from the lockfile ──────────────────────
FROM base AS deps
COPY content-studio/package.json content-studio/package-lock.json content-studio/.npmrc ./
COPY content-studio/packages/shared/package.json packages/shared/
COPY content-studio/packages/db/package.json packages/db/
COPY content-studio/packages/pipeline/package.json packages/pipeline/
COPY content-studio/apps/api/package.json apps/api/
COPY content-studio/apps/worker/package.json apps/worker/
COPY content-studio/apps/web/package.json apps/web/
# @studio/db's postinstall runs `prisma generate`, so the schema must be present.
COPY content-studio/packages/db/prisma packages/db/prisma
RUN npm ci --no-audit --no-fund

# ── build: compile the API and the worker ────────────────────────────────────
FROM deps AS build
COPY content-studio/tsconfig.base.json ./
COPY content-studio/packages packages
COPY content-studio/apps/api apps/api
COPY content-studio/apps/worker apps/worker
RUN npx prisma generate --schema packages/db/prisma/schema.prisma \
 && npm run build -w @studio/api \
 && npm run build -w @studio/worker

# ── runtime ──────────────────────────────────────────────────────────────────
FROM base AS runtime
ARG APP_VERSION=dev
ENV NODE_ENV=production \
    APP_VERSION=${APP_VERSION} \
    PROMPTS_DIR=/prompts \
    API_HOST=0.0.0.0
COPY --from=build --chown=node:node /app /app
COPY --chown=node:node prompts /prompts
COPY --chown=node:node content-studio/deploy/start-backend.mjs /app/deploy/start-backend.mjs
USER node
EXPOSE 4000
CMD ["node", "/app/deploy/start-backend.mjs"]
