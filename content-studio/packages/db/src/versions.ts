import { GenerationStatus, PostVersionSource, type Prisma, type PrismaClient } from "@prisma/client";
import type {
  JudgeData,
  PipelineIssue,
  PostData,
  PostVersion,
  PostVersionFailure,
  ResearchData,
  ValidationData,
} from "@studio/shared";
import { toJson, toPostVersion } from "./mappers";

const ACTIVE_STATUSES = [GenerationStatus.QUEUED, GenerationStatus.RUNNING];

export interface NewEditedVersion {
  generationId: string;
  userId: string;
  content: string;
  basedOnVersionId: string | null;
}

export interface NewImprovedVersion {
  generationId: string;
  userId: string;
  feedback: string;
  basedOnVersionId: string;
}

/** Everything the worker needs to improve a version: the version, its base and the run. */
export interface ImproveInput {
  id: string;
  status: GenerationStatus;
  feedback: string | null;
  /** The text to revise; null when the base version is gone or has no text. */
  baseContent: string | null;
  run: {
    id: string;
    userId: string;
    topic: string;
    tone: string;
    postType: string;
    promptVersion: string;
    research: ResearchData | null;
  };
}

export interface ImprovedResult {
  post: PostData;
  validation: ValidationData;
  judge: JudgeData;
  issues: PipelineIssue[];
}

/** Data for version 1, copied from a run's post. Shared by the worker (on success) and the backfill. */
export function generatedVersionData(run: {
  generationId: string;
  userId: string;
  post: PostData;
  validation: ValidationData;
  judge: JudgeData;
  issues: PipelineIssue[];
  agentModel: string | null;
  judgeModel: string | null;
}): Prisma.PostVersionUncheckedCreateInput {
  return {
    generationId: run.generationId,
    userId: run.userId,
    number: 1,
    source: PostVersionSource.GENERATED,
    status: GenerationStatus.SUCCEEDED,
    content: run.post.content,
    hook: run.post.hook,
    wordCount: run.post.wordCount,
    validatorScore: run.validation.score,
    judgeScore: run.judge.overall,
    validation: toJson(run.validation),
    judge: toJson(run.judge),
    issues: toJson(run.issues),
    agentModel: run.agentModel,
    judgeModel: run.judgeModel,
  };
}

export function createPostVersionRepository(prisma: PrismaClient) {
  /**
   * Inserts the run's next version number. The run's row is locked for the transaction, so
   * concurrent edits and improvements of one run take numbers one at a time.
   */
  async function insertNext(
    data: Omit<Prisma.PostVersionUncheckedCreateInput, "number">,
  ): Promise<PostVersion> {
    return prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM generations WHERE id = ${data.generationId}::uuid FOR UPDATE`;
      const last = await tx.postVersion.aggregate({
        where: { generationId: data.generationId },
        _max: { number: true },
      });
      const row = await tx.postVersion.create({ data: { ...data, number: (last._max.number ?? 0) + 1 } });
      return toPostVersion(row);
    });
  }

  return {
    /** A run's versions, newest first. Callers check that the run belongs to the user. */
    async list(generationId: string): Promise<PostVersion[]> {
      const rows = await prisma.postVersion.findMany({
        where: { generationId },
        orderBy: { number: "desc" },
      });
      return rows.map(toPostVersion);
    },

    async findById(generationId: string, versionId: string): Promise<PostVersion | null> {
      const row = await prisma.postVersion.findFirst({ where: { id: versionId, generationId } });
      return row ? toPostVersion(row) : null;
    },

    /** The newest successful version, which a share link shows. */
    async findLatestSucceeded(generationId: string): Promise<PostVersion | null> {
      const row = await prisma.postVersion.findFirst({
        where: { generationId, status: GenerationStatus.SUCCEEDED, content: { not: null } },
        orderBy: { number: "desc" },
      });
      return row ? toPostVersion(row) : null;
    },

    /** A manual edit: succeeded at once, unscored. */
    createEdited(input: NewEditedVersion): Promise<PostVersion> {
      return insertNext({
        generationId: input.generationId,
        userId: input.userId,
        source: PostVersionSource.EDITED,
        status: GenerationStatus.SUCCEEDED,
        content: input.content,
        basedOnVersionId: input.basedOnVersionId,
      });
    },

    /** A queued improvement; the worker fills in the text and scores. */
    createImproved(input: NewImprovedVersion): Promise<PostVersion> {
      return insertNext({
        generationId: input.generationId,
        userId: input.userId,
        source: PostVersionSource.IMPROVED,
        status: GenerationStatus.QUEUED,
        feedback: input.feedback,
        basedOnVersionId: input.basedOnVersionId,
      });
    },

    async findImproveInput(versionId: string): Promise<ImproveInput | null> {
      const row = await prisma.postVersion.findUnique({
        where: { id: versionId },
        select: {
          id: true,
          status: true,
          feedback: true,
          basedOn: { select: { content: true } },
          generation: {
            select: {
              id: true,
              userId: true,
              topic: true,
              tone: true,
              postType: true,
              promptVersion: true,
              research: true,
            },
          },
        },
      });
      if (!row) return null;
      const { generation } = row;
      return {
        id: row.id,
        status: row.status,
        feedback: row.feedback,
        baseContent: row.basedOn?.content ?? null,
        run: {
          ...generation,
          research: generation.research as unknown as ResearchData | null,
        },
      };
    },

    async markRunning(versionId: string, models: { agentModel: string; judgeModel: string | null }) {
      await prisma.postVersion.update({
        where: { id: versionId },
        data: {
          status: GenerationStatus.RUNNING,
          agentModel: models.agentModel,
          judgeModel: models.judgeModel,
          failureCode: null,
          failureDetail: null,
        },
      });
    },

    async complete(versionId: string, result: ImprovedResult): Promise<void> {
      await prisma.postVersion.update({
        where: { id: versionId },
        data: {
          status: GenerationStatus.SUCCEEDED,
          content: result.post.content,
          hook: result.post.hook,
          wordCount: result.post.wordCount,
          validation: toJson(result.validation),
          validatorScore: result.validation.score,
          judge: toJson(result.judge),
          judgeScore: result.judge.overall,
          issues: toJson(result.issues),
        },
      });
    },

    /** Marks a version failed unless it already finished. Returns false if nothing changed. */
    async fail(versionId: string, failure: PostVersionFailure, issues?: PipelineIssue[]): Promise<boolean> {
      const { count } = await prisma.postVersion.updateMany({
        where: { id: versionId, status: { in: ACTIVE_STATUSES } },
        data: {
          status: GenerationStatus.FAILED,
          failureCode: failure.code,
          failureDetail: failure.detail,
          ...(issues ? { issues: toJson(issues) } : {}),
        },
      });
      return count > 0;
    },
  };
}

export type PostVersionRepository = ReturnType<typeof createPostVersionRepository>;
