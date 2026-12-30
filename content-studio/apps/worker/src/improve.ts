import type { PostVersionRepository } from "@studio/db";
import type { Pipeline } from "@studio/pipeline";
import {
  describeError,
  isTerminalStatus,
  type ImproveVersionJobData,
  type PipelineIssue,
  type PostVersionFailure,
} from "@studio/shared";
import { UnrecoverableError, type Job } from "bullmq";
import type { Logger } from "pino";
import { noTracing, type Tracing } from "./tracing";

/** A failure the revision reported itself (the writer gave nothing usable). */
export class ImproveFailure extends Error {
  override readonly name = "ImproveFailure";
  constructor(readonly failure: PostVersionFailure) {
    super(`${failure.code}${failure.detail ? `: ${failure.detail}` : ""}`);
  }
}

export interface ImproveProcessorDeps {
  versions: Pick<PostVersionRepository, "findImproveInput" | "markRunning" | "complete" | "fail">;
  pipeline: Pick<Pipeline, "revise">;
  models: { agent: string; judge: string | null };
  logger: Logger;
  /** Langfuse; defaults to none. */
  tracing?: Tracing;
}

/**
 * Improves one post version: the writer revises its base version from the author's feedback,
 * then the validator and judge score the result. The outcome is stored on the version row
 * (RUNNING → SUCCEEDED or FAILED). The run itself, its research and memory are left alone.
 */
export function createImproveProcessor(deps: ImproveProcessorDeps) {
  const tracing = deps.tracing ?? noTracing;
  return async function processImprovement(job: Job<ImproveVersionJobData>): Promise<void> {
    const { versionId } = job.data;
    const attempt = job.attemptsMade + 1;
    const log = deps.logger.child({ versionId, jobId: job.id, attempt });

    const input = await deps.versions.findImproveInput(versionId);
    if (!input) throw new UnrecoverableError(`Post version ${versionId} does not exist`);
    if (isTerminalStatus(input.status)) {
      log.warn({ status: input.status }, "Version already finished; skipping duplicate job");
      return;
    }

    let issues: PipelineIssue[] = [];
    try {
      // Checked before any model call: without a base text or feedback there is nothing to revise.
      if (input.baseContent === null || !input.feedback) {
        throw new UnrecoverableError("The version to improve has no text or no feedback");
      }
      await deps.versions.markRunning(versionId, {
        agentModel: deps.models.agent,
        judgeModel: deps.models.judge,
      });
      log.info({ generationId: input.run.id, promptVersion: input.run.promptVersion }, "Improvement started");

      const revisionInput = {
        topic: input.run.topic,
        tone: input.run.tone,
        postType: input.run.postType,
        promptVersion: input.run.promptVersion,
        currentPost: input.baseContent,
        feedback: input.feedback,
        research: input.run.research,
      };
      const trace = {
        name: "improve-version",
        userId: input.run.userId,
        sessionId: input.run.id, // Same session as the run it improves.
        tags: [input.run.promptVersion, input.run.tone, input.run.postType],
        metadata: { versionId, attempt: String(attempt), agentModel: deps.models.agent },
      };
      const result = await tracing.trace(trace, async (score) => {
        const revised = await deps.pipeline.revise(revisionInput);
        score("validator_score", revised.validation?.score ?? null);
        score("judge_overall", revised.judge?.overall ?? null);
        return revised;
      });
      issues = result.issues;
      if (!result.post || !result.validation || !result.judge) {
        const writerIssue = issues.find((entry) => entry.code === "WRITER_FAILED");
        throw new ImproveFailure({ code: "WRITER_FAILED", detail: writerIssue?.detail ?? null });
      }
      await deps.versions.complete(versionId, {
        post: result.post,
        validation: result.validation,
        judge: result.judge,
        issues,
      });
      log.info({ issues: issues.length }, "Improvement finished");
    } catch (error) {
      const failure: PostVersionFailure =
        error instanceof ImproveFailure
          ? error.failure
          : { code: "PIPELINE_ERROR", detail: describeError(error) };
      const finalAttempt = error instanceof UnrecoverableError || attempt >= (job.opts.attempts ?? 1);
      if (finalAttempt) await deps.versions.fail(versionId, failure, issues);
      log.error({ err: error, failure, finalAttempt }, "Improvement failed");
      throw error;
    }
  };
}
