import type { UserRepository } from "@studio/db";
import { API_TOKEN_AUDIENCE, API_TOKEN_ISSUER, API_TOKEN_QUERY_PARAM, normalizeEmail } from "@studio/shared";
import type { FastifyRequest, onRequestHookHandler } from "fastify";
import { errors, jwtVerify } from "jose";
import { AppError } from "./errors";

/** The caller, set on every /v1 request by the auth hook. */
export interface AuthUser {
  id: string;
  email: string;
  name: string | null;
}

declare module "fastify" {
  interface FastifyRequest {
    user: AuthUser | null;
  }
  interface FastifyContextConfig {
    /** Also accept the token as `?access_token=` (only for EventSource, which cannot send headers). */
    allowQueryToken?: boolean;
  }
}

export interface ApiTokenClaims {
  email: string;
  name: string | null;
  picture: string | null;
}

const unauthenticated = (message: string) => new AppError("UNAUTHENTICATED", 401, message);

/** Verifies a token minted by the web app: HS256, our issuer and audience, not expired. */
export async function verifyApiToken(token: string, key: Uint8Array): Promise<ApiTokenClaims> {
  const { payload } = await jwtVerify(token, key, {
    algorithms: ["HS256"],
    issuer: API_TOKEN_ISSUER,
    audience: API_TOKEN_AUDIENCE,
    requiredClaims: ["sub", "exp"],
  });
  const text = (value: unknown) => (typeof value === "string" && value ? value : null);
  const email = text(payload.sub);
  if (!email?.includes("@")) throw new errors.JWTClaimValidationFailed("sub is not an email", payload, "sub");
  return { email: normalizeEmail(email), name: text(payload.name), picture: text(payload.picture) };
}

function readToken(request: FastifyRequest): string | null {
  const header = request.headers.authorization;
  if (header) return /^Bearer\s+(\S+)$/i.exec(header)?.[1] ?? null;
  if (request.routeOptions.config.allowQueryToken) {
    const value = (request.query as Record<string, unknown> | undefined)?.[API_TOKEN_QUERY_PARAM];
    return typeof value === "string" && value ? value : null;
  }
  return null;
}

const USER_CACHE_MAX = 10_000;

/**
 * Maps a verified email to its user row, creating the row on first sight.
 * Ids are cached per process so a signed-in user costs one upsert, not one per request.
 */
function userCache(users: Pick<UserRepository, "upsertByEmail">) {
  const cache = new Map<string, Promise<AuthUser>>();
  return (claims: ApiTokenClaims): Promise<AuthUser> => {
    let user = cache.get(claims.email);
    if (!user) {
      if (cache.size >= USER_CACHE_MAX) cache.clear();
      user = users.upsertByEmail({ email: claims.email, name: claims.name, image: claims.picture });
      // Concurrent first requests share one upsert; a failed one is retried next time.
      user.catch(() => cache.delete(claims.email));
      cache.set(claims.email, user);
    }
    return user;
  };
}

/** onRequest hook for every /v1 route: 401 UNAUTHENTICATED unless a valid token is sent. */
export function authenticate(options: {
  secret: string;
  users: Pick<UserRepository, "upsertByEmail">;
}): onRequestHookHandler {
  const key = new TextEncoder().encode(options.secret);
  const resolveUser = userCache(options.users);
  return async (request) => {
    const token = readToken(request);
    if (!token) throw unauthenticated("Sign in required: send Authorization: Bearer <token>");
    let claims: ApiTokenClaims;
    try {
      claims = await verifyApiToken(token, key);
    } catch (error) {
      throw unauthenticated(error instanceof errors.JWTExpired ? "Token expired" : "Invalid token");
    }
    request.user = await resolveUser(claims);
  };
}

/** The caller of a /v1 route. The auth hook has already rejected anonymous requests. */
export function requireUser(request: FastifyRequest): AuthUser {
  if (!request.user) throw unauthenticated("Sign in required");
  return request.user;
}

/** Removes the query-string token from a URL before it is logged. */
export function redactTokenInUrl(url: string): string {
  return url.replace(new RegExp(`([?&]${API_TOKEN_QUERY_PARAM}=)[^&#]*`, "gi"), "$1[REDACTED]");
}
