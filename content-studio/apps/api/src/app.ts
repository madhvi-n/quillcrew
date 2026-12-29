import { randomUUID } from "node:crypto";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import { API_PREFIX, SHARED_PREFIX } from "@studio/shared";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import type { ApiConfig } from "./config";
import type { AppDeps } from "./deps";
import { authenticate, redactTokenInUrl } from "./lib/auth";
import { AppError, errorHandler, sendError } from "./lib/errors";
import { generationRoutes } from "./routes/generations";
import { catalogRoutes, healthRoutes, insightsRoutes, promptRoutes } from "./routes/meta";
import { publicShareRoutes, shareRoutes } from "./routes/shares";
import { versionRoutes } from "./routes/versions";

export function loggerOptions(config: ApiConfig) {
  return {
    level: config.log.level,
    redact: ["req.headers.authorization", "req.headers.cookie"],
    serializers: {
      // Fastify's default request serializer, minus the SSE route's ?access_token= value.
      req: (request: FastifyRequest) => ({
        method: request.method,
        url: redactTokenInUrl(request.url),
        host: request.host,
        remoteAddress: request.ip,
        remotePort: request.socket?.remotePort,
      }),
    },
    ...(config.log.pretty
      ? {
          transport: {
            target: "pino-pretty",
            options: { translateTime: "SYS:HH:MM:ss", ignore: "pid,hostname" },
          },
        }
      : {}),
  };
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { config } = deps;
  const app = Fastify({
    logger: loggerOptions(config),
    bodyLimit: config.server.bodyLimit,
    trustProxy: config.server.trustProxy,
    requestIdHeader: "x-request-id",
    genReqId: () => randomUUID(),
  });
  app.decorateRequest("user", null);

  await app.register(helmet);
  await app.register(cors, {
    origin: config.server.corsOrigins,
    methods: ["GET", "POST", "PATCH", "DELETE"],
    exposedHeaders: ["location"],
  });
  await app.register(rateLimit, {
    global: false, // Only routes that opt in (creating or improving, public suggestions) are limited.
    ...(deps.rateLimitRedis ? { redis: deps.rateLimitRedis } : {}),
    nameSpace: `${config.queue.prefix}:rate-limit:`,
    // Per user: the auth hook runs before the limiter. IP only if a request got past it anonymously.
    keyGenerator: (request) => request.user?.id ?? request.ip,
    skipOnError: true,
    errorResponseBuilder: (_request, context) =>
      new AppError("RATE_LIMITED", context.statusCode, `Rate limit exceeded, retry in ${context.after}`),
  });

  app.setErrorHandler(errorHandler);
  app.setNotFoundHandler((request, reply) =>
    sendError(reply, 404, "NOT_FOUND", `Route ${request.method} ${request.url} not found`),
  );

  await app.register(healthRoutes(deps));
  await app.register(
    async (v1) => {
      // Every /v1 route needs a signed-in user (the catalog too: only the signed-in UI reads it).
      v1.addHook("onRequest", authenticate({ secret: config.auth.secret, users: deps.users }));
      await v1.register(catalogRoutes(deps));
      await v1.register(generationRoutes(deps));
      await v1.register(versionRoutes(deps));
      await v1.register(shareRoutes(deps));
      await v1.register(insightsRoutes(deps));
      await v1.register(promptRoutes(deps));
    },
    { prefix: API_PREFIX },
  );
  // Share links are opened by people who are not signed in. A sibling of the /v1 scope, so the
  // auth hook above (encapsulated in that scope) never runs here.
  await app.register(publicShareRoutes(deps), { prefix: SHARED_PREFIX });

  return app;
}
