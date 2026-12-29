import type { PrismaClient } from "@prisma/client";
import { normalizeEmail } from "@studio/shared";

/** Owner of every run that existed before sign-in was added (see the add_users migration). */
export const LEGACY_OWNER_EMAIL = "legacy@localhost";

export interface UserProfile {
  email: string;
  name?: string | null;
  image?: string | null;
}

export interface UserRecord {
  id: string;
  email: string;
  name: string | null;
}

export function createUserRepository(prisma: PrismaClient) {
  return {
    /** Creates the user on first sight; refreshes name and avatar when the provider sends them. */
    async upsertByEmail(profile: UserProfile): Promise<UserRecord> {
      const email = normalizeEmail(profile.email);
      const details = {
        ...(profile.name ? { name: profile.name } : {}),
        ...(profile.image ? { image: profile.image } : {}),
      };
      return prisma.user.upsert({
        where: { email },
        create: { email, ...details },
        update: details,
        select: { id: true, email: true, name: true },
      });
    },

    findByEmail(email: string): Promise<UserRecord | null> {
      return prisma.user.findUnique({
        where: { email: normalizeEmail(email) },
        select: { id: true, email: true, name: true },
      });
    },

    /** Moves every run (with its post versions and share links) from one user to another. Returns how many runs moved. */
    async transferGenerations(fromUserId: string, toUserId: string): Promise<number> {
      const move = { where: { userId: fromUserId }, data: { userId: toUserId } };
      const [runs] = await prisma.$transaction([
        prisma.generation.updateMany(move),
        prisma.postVersion.updateMany(move),
        prisma.postShare.updateMany(move),
      ]);
      return runs.count;
    },
  };
}

export type UserRepository = ReturnType<typeof createUserRepository>;
