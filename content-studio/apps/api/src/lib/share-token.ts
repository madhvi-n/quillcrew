import { createHash, randomBytes } from "node:crypto";

/** 32 random bytes: a link that can't be guessed. */
const TOKEN_BYTES = 32;

/** Only the hash is stored, so a database leak doesn't expose working links. */
export function hashShareToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** A new share token (base64url, 43 characters) and the hash to store. The token is shown once. */
export function createShareToken(): { token: string; tokenHash: string } {
  const token = randomBytes(TOKEN_BYTES).toString("base64url");
  return { token, tokenHash: hashShareToken(token) };
}
