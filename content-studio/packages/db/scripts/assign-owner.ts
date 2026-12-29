/**
 * Gives you the runs that existed before sign-in was added. The add_users
 * migration assigned them to a placeholder user (legacy@localhost); this moves
 * all of them to the user with your email, creating that user if you have not
 * signed in yet.
 *
 *   npm run db:assign-owner -- --email you@example.com     (from content-studio/)
 *
 * Safe to re-run: once the placeholder owns nothing, it moves nothing.
 */
import { parseArgs } from "node:util";
import { normalizeEmail, parseEnv } from "@studio/shared";
import { z } from "zod";
import { createPrismaClient } from "../src/client";
import { createUserRepository, LEGACY_OWNER_EMAIL } from "../src/users";

const { values: args } = parseArgs({ options: { email: { type: "string" } }, strict: true });
const env = parseEnv(z.object({ DATABASE_URL: z.string().min(1) }), "assign-owner");

async function main(): Promise<void> {
  const email = z.email().safeParse(args.email);
  if (!email.success) {
    throw new Error("Pass the email you sign in with: `npm run db:assign-owner -- --email you@example.com`.");
  }
  if (normalizeEmail(email.data) === LEGACY_OWNER_EMAIL) {
    throw new Error(`${LEGACY_OWNER_EMAIL} is the placeholder owner; pass your own email.`);
  }
  const prisma = createPrismaClient({ url: env.DATABASE_URL });
  try {
    const users = createUserRepository(prisma);
    const owner = await users.upsertByEmail({ email: email.data });
    const legacy = await users.findByEmail(LEGACY_OWNER_EMAIL);
    const moved = legacy ? await users.transferGenerations(legacy.id, owner.id) : 0;
    console.log(`Moved ${moved} runs from ${LEGACY_OWNER_EMAIL} to ${owner.email}.`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
