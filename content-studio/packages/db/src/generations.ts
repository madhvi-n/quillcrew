import { GenerationSource, GenerationStatus, type Prisma, type PrismaClient } from "@prisma/client";
import {
  GENERATION_STATUSES,
  rankByOverlap,
  tokenizeTopic,
  type GenerationDetail,
  type GenerationFailure,
  type GenerationSummary,
  type Insights,
  type InsightsGroup,
  type InsightsPromptVersion,
  type JudgeCriterion,
  type JudgeData,
  type ListGenerationsQuery,
  type Page,
  type PipelineIssue,
  type PostData,
  type PromptVersionScores,
  type ResearchData,
  type StepEvent,
  type StepRun,
  type ValidationData,
} from "@studio/shared";
import { summarySelect, toDetail, toJson, toSummary } from "./mappers";
import { generatedVersionData } from "./versions";

export interface CreateGenerationInput {
  /** Owner of the run. */
  userId: string;
  topic: string;
  tone: string;
  postType: string;
  promptVersion: string;
  /** Defaults to STUDIO (the database default). */
  source?: GenerationSource;
}

export interface RunInput {
  id: string;
  userId: string;
  status: GenerationStatus;
  source: GenerationSource;
  topic: string;
  tone: string;
  postType: string;
  promptVersion: string;
}

export interface CompletedResult {
  research: ResearchData;
  post: PostData;
  validation: ValidationData;
  judge: JudgeData;
  issues: PipelineIssue[];
}

export interface MemoryRow {
  topic: string;
  tone: string;
  postContent: string;
  validatorScore: number | null;
  judgeScore: number | null;
}

const ACTIVE_STATUSES = [GenerationStatus.QUEUED, GenerationStatus.RUNNING];

interface TrendRow {
  day: string;
  count: number;
  avg_validator: number | null;
  avg_judge: number | null;
}

/** Averages for one prompt version: `all_*` over every successful run, `eval_*` over EVAL runs only. */
interface PromptVersionRow {
  version: string;
  all_count: number;
  all_judge: number | null;
  all_validator: number | null;
  all_hook: number | null;
  all_authenticity: number | null;
  all_clarity: number | null;
  all_engagement: number | null;
  all_tone_match: number | null;
  eval_count: number;
  eval_judge: number | null;
  eval_validator: number | null;
  eval_hook: number | null;
  eval_authenticity: number | null;
  eval_clarity: number | null;
  eval_engagement: number | null;
  eval_tone_match: number | null;
}

const naturalOrder = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

function toVersionScores(row: PromptVersionRow, scope: "all" | "eval"): PromptVersionScores {
  const criteria: Record<JudgeCriterion, number | null> = {
    hook: row[`${scope}_hook`],
    authenticity: row[`${scope}_authenticity`],
    clarity: row[`${scope}_clarity`],
    engagement: row[`${scope}_engagement`],
    toneMatch: row[`${scope}_tone_match`],
  };
  return {
    count: row[`${scope}_count`],
    avgJudge: row[`${scope}_judge`],
    avgValidator: row[`${scope}_validator`],
    criteria,
  };
}

interface GapRow {
  id: string;
  topic: string;
  validator_score: number;
  judge_score: number;
  gap: number;
}

export function createGenerationRepository(prisma: PrismaClient) {
  return {
    async create(input: CreateGenerationInput): Promise<GenerationSummary> {
      const row = await prisma.generation.create({
        data: { ...input, topicTokens: tokenizeTopic(input.topic) },
        select: summarySelect,
      });
      return toSummary(row);
    },

    /** With `userId`, another user's run is reported as missing (the API answers 404, not 403). */
    async findById(id: string, scope: { userId?: string } = {}): Promise<GenerationDetail | null> {
      const row = await prisma.generation.findUnique({
        where: { id, ...(scope.userId ? { userId: scope.userId } : {}) },
      });
      return row ? toDetail(row) : null;
    },

    findRunInput(id: string): Promise<RunInput | null> {
      return prisma.generation.findUnique({
        where: { id },
        select: {
          id: true,
          userId: true,
          status: true,
          source: true,
          topic: true,
          tone: true,
          postType: true,
          promptVersion: true,
        },
      });
    },

    /** One user's runs. Keyset pagination on (createdAt, id): stable and index-backed, unlike OFFSET. */
    async list(userId: string, query: ListGenerationsQuery): Promise<Page<GenerationSummary>> {
      const where: Prisma.GenerationWhereInput = {
        userId,
        ...(query.status ? { status: query.status } : {}),
        ...(query.tone ? { tone: query.tone } : {}),
        ...(query.postType ? { postType: query.postType } : {}),
        ...(query.q ? { topic: { contains: query.q, mode: "insensitive" } } : {}),
      };
      const rows = await prisma.generation.findMany({
        where,
        select: summarySelect,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: query.limit + 1,
        ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
      });
      const hasMore = rows.length > query.limit;
      const items = (hasMore ? rows.slice(0, query.limit) : rows).map(toSummary);
      return { items, nextCursor: hasMore ? (items.at(-1)?.id ?? null) : null };
    },

    async markRunning(
      id: string,
      run: { attempt: number; agentModel: string; judgeModel: string | null },
    ): Promise<void> {
      await prisma.generation.update({
        where: { id },
        data: {
          status: GenerationStatus.RUNNING,
          attempts: run.attempt,
          agentModel: run.agentModel,
          judgeModel: run.judgeModel,
          startedAt: new Date(),
          currentStep: null,
          steps: [], // A retried job runs the graph again from the start.
          failureCode: null,
          failureStep: null,
          failureDetail: null,
        },
      });
    },

    /**
     * Persists one finished step so a page refresh mid-run shows everything so far. The step's
     * output columns hold its latest iteration; `steps` keeps a record of every iteration.
     */
    async saveStep(id: string, event: StepEvent): Promise<void> {
      const data: Prisma.GenerationUpdateInput = {
        currentStep: event.step,
        issues: toJson(event.issues),
      };
      switch (event.step) {
        case "research":
          data.research = toJson(event.data);
          break;
        case "write":
          if (event.data) {
            data.post = toJson(event.data);
            data.postContent = event.data.content;
            data.hook = event.data.hook;
          }
          break;
        case "validate":
          data.validation = toJson(event.data);
          data.validatorScore = event.data.score;
          break;
        case "judge":
          data.judge = toJson(event.data);
          data.judgeScore = event.data.overall;
          break;
        case "memory":
          break;
      }
      const run: StepRun = {
        step: event.step,
        iteration: event.iteration,
        finishedAt: new Date().toISOString(),
      };
      await prisma.$transaction([
        prisma.generation.update({ where: { id }, data }),
        // Appended in SQL: a read-modify-write could drop a record if two writes raced.
        prisma.$executeRaw`UPDATE generations SET steps = steps || ${JSON.stringify([run])}::jsonb WHERE id = ${id}::uuid`,
      ]);
    },

    /**
     * The pipeline's memory node: one transaction that makes the run visible to memory and
     * creates its post's version 1 (a retried job finds version 1 already there).
     */
    async complete(id: string, result: CompletedResult): Promise<void> {
      await prisma.$transaction(async (tx) => {
        const run = await tx.generation.update({
          where: { id },
          data: {
            status: GenerationStatus.SUCCEEDED,
            research: toJson(result.research),
            post: toJson(result.post),
            postContent: result.post.content,
            hook: result.post.hook,
            validation: toJson(result.validation),
            validatorScore: result.validation.score,
            judge: toJson(result.judge),
            judgeScore: result.judge.overall,
            issues: toJson(result.issues),
            finishedAt: new Date(),
          },
          select: { userId: true, agentModel: true, judgeModel: true },
        });
        await tx.postVersion.upsert({
          where: { generationId_number: { generationId: id, number: 1 } },
          create: generatedVersionData({ generationId: id, ...run, ...result }),
          update: {},
        });
      });
    },

    /** Marks a run failed unless it already finished. Returns false if nothing changed. */
    async fail(id: string, failure: GenerationFailure, issues?: PipelineIssue[]): Promise<boolean> {
      const { count } = await prisma.generation.updateMany({
        where: { id, status: { in: ACTIVE_STATUSES } },
        data: {
          status: GenerationStatus.FAILED,
          failureCode: failure.code,
          failureStep: failure.step,
          failureDetail: failure.detail,
          finishedAt: new Date(),
          ...(issues ? { issues: toJson(issues) } : {}),
        },
      });
      return count > 0;
    },

    /**
     * One user's past successful posts that share words with `topic`. The GIN index on
     * topic_tokens narrows candidates in SQL; exact ranking happens in memory.
     */
    async findMemory(
      topic: string,
      options: { userId: string; limit: number; minOverlap: number; candidateLimit: number },
    ): Promise<MemoryRow[]> {
      const tokens = tokenizeTopic(topic);
      if (options.minOverlap > 0 && tokens.length === 0) return [];
      const candidates = await prisma.generation.findMany({
        where: {
          userId: options.userId,
          status: GenerationStatus.SUCCEEDED,
          postContent: { not: null },
          ...(options.minOverlap > 0 ? { topicTokens: { hasSome: tokens } } : {}),
        },
        select: {
          topic: true,
          topicTokens: true,
          tone: true,
          postContent: true,
          validatorScore: true,
          judgeScore: true,
          createdAt: true,
        },
        orderBy: { createdAt: "desc" },
        take: options.candidateLimit,
      });
      return rankByOverlap(tokens, candidates, options).map((row) => ({
        topic: row.topic,
        tone: row.tone,
        postContent: row.postContent ?? "",
        validatorScore: row.validatorScore,
        judgeScore: row.judgeScore,
      }));
    },

    /** One user's aggregates. They run in Postgres, in parallel; only small result sets come back. */
    async insights(options: { userId: string; timeZone: string; trendDays: number }): Promise<Insights> {
      const { userId } = options;
      const succeeded = { userId, status: GenerationStatus.SUCCEEDED };
      const groupArgs = {
        where: succeeded,
        _count: { _all: true },
        _avg: { validatorScore: true, judgeScore: true },
      } as const;

      const [byStatus, averages, byTone, byPostType, trendRows, gapRows, versionRows] = await Promise.all([
        prisma.generation.groupBy({ by: ["status"], where: { userId }, _count: { _all: true } }),
        prisma.generation.aggregate({
          where: succeeded,
          _count: { _all: true },
          _avg: { validatorScore: true, judgeScore: true },
        }),
        prisma.generation.groupBy({ by: ["tone"], ...groupArgs, orderBy: { _count: { tone: "desc" } } }),
        prisma.generation.groupBy({
          by: ["postType"],
          ...groupArgs,
          orderBy: { _count: { postType: "desc" } },
        }),
        prisma.$queryRaw<TrendRow[]>`
          SELECT to_char(date_trunc('day', created_at AT TIME ZONE ${options.timeZone}), 'YYYY-MM-DD') AS day,
                 count(*)::int AS count,
                 avg(validator_score)::float8 AS avg_validator,
                 avg(judge_score)::float8 AS avg_judge
          FROM generations
          WHERE user_id = ${userId}::uuid
            AND status = ${GenerationStatus.SUCCEEDED}::"GenerationStatus"
            AND created_at >= now() - make_interval(days => ${options.trendDays}::int)
          GROUP BY 1
          ORDER BY 1`,
        prisma.$queryRaw<GapRow[]>`
          SELECT id::text, topic, validator_score, judge_score,
                 round(abs(validator_score - judge_score)::numeric, 1)::float8 AS gap
          FROM generations
          WHERE user_id = ${userId}::uuid
            AND status = ${GenerationStatus.SUCCEEDED}::"GenerationStatus"
            AND validator_score IS NOT NULL AND judge_score IS NOT NULL
          ORDER BY gap DESC, created_at DESC
          LIMIT 1`,
        // Per-criterion scores live in the judge JSON (JudgeData.scores); JSON null averages as SQL NULL.
        prisma.$queryRaw<PromptVersionRow[]>`
          WITH runs AS (
            SELECT prompt_version,
                   source = ${GenerationSource.EVAL}::"GenerationSource" AS is_eval,
                   judge_score,
                   validator_score,
                   (judge->'scores'->>'hook')::float8 AS hook,
                   (judge->'scores'->>'authenticity')::float8 AS authenticity,
                   (judge->'scores'->>'clarity')::float8 AS clarity,
                   (judge->'scores'->>'engagement')::float8 AS engagement,
                   (judge->'scores'->>'toneMatch')::float8 AS tone_match
            FROM generations
            WHERE user_id = ${userId}::uuid
              AND status = ${GenerationStatus.SUCCEEDED}::"GenerationStatus"
          )
          SELECT prompt_version AS version,
                 count(*)::int AS all_count,
                 avg(judge_score)::float8 AS all_judge,
                 avg(validator_score)::float8 AS all_validator,
                 avg(hook)::float8 AS all_hook,
                 avg(authenticity)::float8 AS all_authenticity,
                 avg(clarity)::float8 AS all_clarity,
                 avg(engagement)::float8 AS all_engagement,
                 avg(tone_match)::float8 AS all_tone_match,
                 (count(*) FILTER (WHERE is_eval))::int AS eval_count,
                 (avg(judge_score) FILTER (WHERE is_eval))::float8 AS eval_judge,
                 (avg(validator_score) FILTER (WHERE is_eval))::float8 AS eval_validator,
                 (avg(hook) FILTER (WHERE is_eval))::float8 AS eval_hook,
                 (avg(authenticity) FILTER (WHERE is_eval))::float8 AS eval_authenticity,
                 (avg(clarity) FILTER (WHERE is_eval))::float8 AS eval_clarity,
                 (avg(engagement) FILTER (WHERE is_eval))::float8 AS eval_engagement,
                 (avg(tone_match) FILTER (WHERE is_eval))::float8 AS eval_tone_match
          FROM runs
          GROUP BY prompt_version`,
      ]);

      const statusCounts = Object.fromEntries(GENERATION_STATUSES.map((s) => [s, 0])) as Record<
        GenerationStatus,
        number
      >;
      for (const group of byStatus) statusCounts[group.status] = group._count._all;

      const toGroup = (
        key: string,
        group: (typeof byTone)[number] | (typeof byPostType)[number],
      ): InsightsGroup => ({
        key,
        count: group._count._all,
        avgValidator: group._avg.validatorScore,
        avgJudge: group._avg.judgeScore,
      });
      const gap = gapRows[0];

      return {
        totals: {
          all: Object.values(statusCounts).reduce((sum, n) => sum + n, 0),
          byStatus: statusCounts,
        },
        averages: {
          validator: averages._avg.validatorScore,
          judge: averages._avg.judgeScore,
          scoredRuns: averages._count._all,
        },
        byTone: byTone.map((group) => toGroup(group.tone, group)),
        byPostType: byPostType.map((group) => toGroup(group.postType, group)),
        byPromptVersion: versionRows
          .sort((a, b) => naturalOrder.compare(a.version, b.version))
          .map((row): InsightsPromptVersion => ({
            version: row.version,
            all: toVersionScores(row, "all"),
            eval: toVersionScores(row, "eval"),
          })),
        trend: {
          timeZone: options.timeZone,
          days: options.trendDays,
          points: trendRows.map((row) => ({
            day: row.day,
            count: row.count,
            avgValidator: row.avg_validator,
            avgJudge: row.avg_judge,
          })),
        },
        largestGap: gap
          ? {
              id: gap.id,
              topic: gap.topic,
              validatorScore: gap.validator_score,
              judgeScore: gap.judge_score,
              gap: gap.gap,
            }
          : null,
      };
    },

    async ping(): Promise<void> {
      await prisma.$queryRaw`SELECT 1`;
    },
  };
}

export type GenerationRepository = ReturnType<typeof createGenerationRepository>;
