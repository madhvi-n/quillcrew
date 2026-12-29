import { GenerationStatus, type PrismaClient } from "@prisma/client";
import type { PostShare, PostSuggestion, SharedPost } from "@studio/shared";

export interface NewSuggestion {
  shareId: string;
  generationId: string;
  versionId: string | null;
  authorName: string | null;
  body: string;
}

/** What the public routes need to know about an active link. Never sent to the client as is. */
export interface ActiveShare {
  id: string;
  generationId: string;
}

const shareSelect = { id: true, createdAt: true, revokedAt: true } as const;

function toShare(row: { id: string; createdAt: Date; revokedAt: Date | null }): PostShare {
  return {
    id: row.id,
    createdAt: row.createdAt.toISOString(),
    revokedAt: row.revokedAt?.toISOString() ?? null,
  };
}

const suggestionSelect = {
  id: true,
  versionId: true,
  version: { select: { number: true } },
  authorName: true,
  body: true,
  createdAt: true,
  resolvedAt: true,
} as const;

function toSuggestion(row: {
  id: string;
  versionId: string | null;
  version: { number: number } | null;
  authorName: string | null;
  body: string;
  createdAt: Date;
  resolvedAt: Date | null;
}): PostSuggestion {
  return {
    id: row.id,
    versionId: row.versionId,
    versionNumber: row.version?.number ?? null,
    authorName: row.authorName,
    body: row.body,
    createdAt: row.createdAt.toISOString(),
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
  };
}

/**
 * Share links and the suggestions left through them. Tokens are hashed by the
 * caller (the API); this package only ever sees the hash.
 */
export function createShareRepository(prisma: PrismaClient) {
  return {
    /** Creates a link and revokes the run's other active links, so one link per run is live. */
    async create(input: { generationId: string; userId: string; tokenHash: string }): Promise<PostShare> {
      const [, row] = await prisma.$transaction([
        prisma.postShare.updateMany({
          where: { generationId: input.generationId, revokedAt: null },
          data: { revokedAt: new Date() },
        }),
        prisma.postShare.create({ data: input, select: shareSelect }),
      ]);
      return toShare(row);
    },

    /** A run's links, newest first. Callers check that the run belongs to the user. */
    async list(generationId: string): Promise<PostShare[]> {
      const rows = await prisma.postShare.findMany({
        where: { generationId },
        select: shareSelect,
        orderBy: { createdAt: "desc" },
      });
      return rows.map(toShare);
    },

    /** Revokes one link of a run. Null if the run has no such link; revoking twice keeps the first time. */
    async revoke(generationId: string, shareId: string): Promise<PostShare | null> {
      const existing = await prisma.postShare.findFirst({
        where: { id: shareId, generationId },
        select: shareSelect,
      });
      if (!existing) return null;
      if (existing.revokedAt) return toShare(existing);
      const row = await prisma.postShare.update({
        where: { id: shareId },
        data: { revokedAt: new Date() },
        select: shareSelect,
      });
      return toShare(row);
    },

    /** The live link with this token hash; revoked links and runs that are no longer successful don't count. */
    async findActiveByTokenHash(tokenHash: string): Promise<ActiveShare | null> {
      return prisma.postShare.findFirst({
        where: {
          tokenHash,
          revokedAt: null,
          generation: { status: GenerationStatus.SUCCEEDED },
        },
        select: { id: true, generationId: true },
      });
    },

    /**
     * The public view of a run: topic, tone, post type and the latest successful version.
     * `versionId` is for recording which version a suggestion was about; it is not sent to visitors.
     */
    async findSharedPost(
      generationId: string,
    ): Promise<{ post: SharedPost; versionId: string | null } | null> {
      const run = await prisma.generation.findUnique({
        where: { id: generationId },
        select: {
          topic: true,
          tone: true,
          postType: true,
          versions: {
            where: { status: GenerationStatus.SUCCEEDED, content: { not: null } },
            orderBy: { number: "desc" },
            take: 1,
            select: { id: true, number: true, content: true },
          },
        },
      });
      if (!run) return null;
      const latest = run.versions[0];
      const shown = latest?.content ? latest : null;
      return {
        post: {
          topic: run.topic,
          tone: run.tone,
          postType: run.postType,
          version: shown?.content ? { number: shown.number, content: shown.content } : null,
        },
        versionId: shown?.id ?? null,
      };
    },

    async addSuggestion(input: NewSuggestion): Promise<PostSuggestion> {
      const row = await prisma.postSuggestion.create({ data: input, select: suggestionSelect });
      return toSuggestion(row);
    },

    /** A run's suggestions, newest first. */
    async listSuggestions(generationId: string): Promise<PostSuggestion[]> {
      const rows = await prisma.postSuggestion.findMany({
        where: { generationId },
        select: suggestionSelect,
        orderBy: { createdAt: "desc" },
      });
      return rows.map(toSuggestion);
    },

    /** Null if the run has no such suggestion. */
    async setSuggestionResolved(
      generationId: string,
      suggestionId: string,
      resolved: boolean,
    ): Promise<PostSuggestion | null> {
      const { count } = await prisma.postSuggestion.updateMany({
        where: { id: suggestionId, generationId },
        data: { resolvedAt: resolved ? new Date() : null },
      });
      if (count === 0) return null;
      const row = await prisma.postSuggestion.findUniqueOrThrow({
        where: { id: suggestionId },
        select: suggestionSelect,
      });
      return toSuggestion(row);
    },
  };
}

export type ShareRepository = ReturnType<typeof createShareRepository>;
