/**
 * The contract for API access tokens. The web app mints a short-lived HS256
 * JWT (signed with AUTH_SECRET) for the signed-in user; the API verifies it.
 */

export const API_TOKEN_ISSUER = "content-studio-web";
export const API_TOKEN_AUDIENCE = "content-studio-api";

/**
 * EventSource cannot send headers, so the live-updates route (and only that
 * route) also accepts the token as this query parameter. The API redacts it
 * from request logs.
 */
export const API_TOKEN_QUERY_PARAM = "access_token";

/** Emails identify users, so they are compared trimmed and lower-cased everywhere. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}
