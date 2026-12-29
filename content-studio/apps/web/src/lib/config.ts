import "server-only";
import { authSecretSchema, envInt, envList, isValidTimeZone, normalizeEmail, parseEnv } from "@studio/shared";
import { z } from "zod";

const schema = z
  .object({
    /** API origin as the browser sees it (live updates and form posts). */
    PUBLIC_API_URL: z.url(),
    /** API origin as the Next.js server sees it; defaults to PUBLIC_API_URL. */
    API_INTERNAL_URL: z.url().optional(),
    APP_TIME_ZONE: z.string().refine(isValidTimeZone, { message: "Unknown IANA time zone" }).default("UTC"),
    HISTORY_PAGE_SIZE: envInt(20, { min: 1 }),
    RECENT_RUNS_LIMIT: envInt(5, { min: 1 }),
    /** Signs sessions and the API tokens; the API must have the same value. */
    AUTH_SECRET: authSecretSchema,
    /** Public origin of this app (OAuth callbacks are built from it). Read by Auth.js itself. */
    AUTH_URL: z.url().optional(),
    AUTH_GITHUB_ID: z.string().min(1).optional(),
    AUTH_GITHUB_SECRET: z.string().min(1).optional(),
    AUTH_GOOGLE_ID: z.string().min(1).optional(),
    AUTH_GOOGLE_SECRET: z.string().min(1).optional(),
    /** Optional: only these emails may sign in. */
    AUTH_ALLOWED_EMAILS: envList(z.email()).optional(),
    /** Lifetime of the tokens the API accepts. */
    API_TOKEN_TTL_SECONDS: envInt(600, { min: 60, max: 3_600 }),
  })
  .superRefine((env, ctx) => {
    for (const provider of ["GITHUB", "GOOGLE"] as const) {
      const id = env[`AUTH_${provider}_ID`];
      const secret = env[`AUTH_${provider}_SECRET`];
      if (Boolean(id) !== Boolean(secret)) {
        ctx.addIssue({
          code: "custom",
          message: `Set both AUTH_${provider}_ID and AUTH_${provider}_SECRET, or neither`,
          path: [id ? `AUTH_${provider}_SECRET` : `AUTH_${provider}_ID`],
        });
      }
    }
    if (!(env.AUTH_GITHUB_ID && env.AUTH_GITHUB_SECRET) && !(env.AUTH_GOOGLE_ID && env.AUTH_GOOGLE_SECRET)) {
      ctx.addIssue({
        code: "custom",
        message:
          "Configure at least one sign-in provider: AUTH_GITHUB_ID + AUTH_GITHUB_SECRET and/or AUTH_GOOGLE_ID + AUTH_GOOGLE_SECRET",
        path: ["AUTH_GITHUB_ID"],
      });
    }
  });

export type AuthProviderId = "github" | "google";

export interface AuthConfig {
  secret: string;
  /** Only the providers whose credentials are set, in display order. */
  providers: Array<{ id: AuthProviderId; clientId: string; clientSecret: string }>;
  /** Lower-cased; null means anyone with an account at a provider may sign in. */
  allowedEmails: string[] | null;
  apiTokenTtlSeconds: number;
}

export interface WebConfig {
  publicApiUrl: string;
  internalApiUrl: string;
  timeZone: string;
  historyPageSize: number;
  recentRunsLimit: number;
  auth: AuthConfig;
}

let cached: WebConfig | undefined;

/**
 * Read at request time, not build time, so one build runs in any environment.
 * (That is also why the browser-facing URL is passed down as a prop instead of
 * being baked in with a NEXT_PUBLIC_ variable.)
 */
export function getConfig(): WebConfig {
  if (!cached) {
    const raw = parseEnv(schema, "web");
    cached = {
      publicApiUrl: raw.PUBLIC_API_URL,
      internalApiUrl: raw.API_INTERNAL_URL ?? raw.PUBLIC_API_URL,
      timeZone: raw.APP_TIME_ZONE,
      historyPageSize: raw.HISTORY_PAGE_SIZE,
      recentRunsLimit: raw.RECENT_RUNS_LIMIT,
      auth: {
        secret: raw.AUTH_SECRET,
        providers: [
          ...(raw.AUTH_GITHUB_ID && raw.AUTH_GITHUB_SECRET
            ? [{ id: "github" as const, clientId: raw.AUTH_GITHUB_ID, clientSecret: raw.AUTH_GITHUB_SECRET }]
            : []),
          ...(raw.AUTH_GOOGLE_ID && raw.AUTH_GOOGLE_SECRET
            ? [{ id: "google" as const, clientId: raw.AUTH_GOOGLE_ID, clientSecret: raw.AUTH_GOOGLE_SECRET }]
            : []),
        ],
        allowedEmails: raw.AUTH_ALLOWED_EMAILS?.map(normalizeEmail) ?? null,
        apiTokenTtlSeconds: raw.API_TOKEN_TTL_SECONDS,
      },
    };
  }
  return cached;
}
