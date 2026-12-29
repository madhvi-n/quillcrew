import { normalizeEmail } from "@studio/shared";
import NextAuth, { type NextAuthConfig } from "next-auth";
import GitHub from "next-auth/providers/github";
import Google from "next-auth/providers/google";
import { getConfig } from "@/lib/config";

/** Where Auth.js sends people to sign in, and back to with `?error=` when sign-in fails. */
export const SIGN_IN_PATH = "/sign-in";

const PROVIDERS = { github: GitHub, google: Google } as const;

/**
 * Auth.js with stateless JWT sessions (no database adapter): the API creates
 * the user row the first time it sees the email. Configured lazily so the
 * environment is read per request, not at build time.
 */
export const { handlers, auth, signIn, signOut } = NextAuth((): NextAuthConfig => {
  const config = getConfig().auth;
  return {
    secret: config.secret,
    session: { strategy: "jwt" },
    providers: config.providers.map(({ id, clientId, clientSecret }) =>
      PROVIDERS[id]({ clientId, clientSecret }),
    ),
    pages: { signIn: SIGN_IN_PATH, error: SIGN_IN_PATH },
    callbacks: {
      signIn({ user, profile, account }) {
        // Every user is keyed by email, so a provider must supply one (GitHub's provider
        // fetches the primary address when the public one is hidden).
        if (!user.email) return false;
        if (account?.provider === "google" && profile?.email_verified === false) return false;
        return !config.allowedEmails || config.allowedEmails.includes(normalizeEmail(user.email));
      },
    },
  };
});
