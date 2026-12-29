import "server-only";
import { API_TOKEN_AUDIENCE, API_TOKEN_ISSUER, normalizeEmail } from "@studio/shared";
import { SignJWT } from "jose";
import type { Session } from "next-auth";
import { getConfig } from "./config";

export interface ApiToken {
  token: string;
  /** Unix time in milliseconds. */
  expiresAt: number;
}

/**
 * A short-lived HS256 JWT for the Content Studio API, signed with AUTH_SECRET
 * (which the API shares). `sub` is the lower-cased email: the API's user key.
 */
export async function mintApiToken(
  user: NonNullable<Session["user"]> & { email: string },
): Promise<ApiToken> {
  const { secret, apiTokenTtlSeconds } = getConfig().auth;
  const issuedAt = Math.floor(Date.now() / 1000);
  const expiresAt = issuedAt + apiTokenTtlSeconds;
  const token = await new SignJWT({ name: user.name ?? null, picture: user.image ?? null })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setSubject(normalizeEmail(user.email))
    .setIssuer(API_TOKEN_ISSUER)
    .setAudience(API_TOKEN_AUDIENCE)
    .setIssuedAt(issuedAt)
    .setExpirationTime(expiresAt)
    .sign(new TextEncoder().encode(secret));
  return { token, expiresAt: expiresAt * 1000 };
}

/** The signed-in user's API token, or null when nobody is signed in. */
export async function tokenForSession(session: Session | null): Promise<ApiToken | null> {
  const email = session?.user?.email;
  return session?.user && email ? mintApiToken({ ...session.user, email }) : null;
}
