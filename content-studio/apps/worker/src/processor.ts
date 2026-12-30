import type { GenerationRepository, RunInput } from "@studio/db";
import { PipelineStepError, type Pipeline } from "@studio/pipeline";
import {
  PIPELINE_STEPS,
  describeError,
  isTerminalStatus,
  type GenerationFailure,
  type GenerationJobData,
  type PipelineIssue,
  type PipelineStep,
  type StepEvent,
} from "@studio/shared";
import { UnrecoverableError, type Job } from "bullmq";
import type { Logger } from "pino";
import { noTracing, type ScoreTrace, type Tracing } from "./tracing";

/** A failure the pipeline reported itself (as opposed to an unexpected exception). */
export class RunFailure extends Error {
  override readonly name = "RunFailure";
  constructor(readonly failure: GenerationFailure) {
    super(`${failure.code}${failure.detail ? `: ${failure.detail}` : ""}`);
  }
}

export interface ProcessorDeps {
  repo: Pick<GenerationRepository, "findRunInput" | "markRunning" | "saveStep" | "fail">;
  pipeline: Pipeline;
  models: { agent: string; judge: string | null };
  logger: Logger;
  /** Langfuse; defaults to none. */
  tracing?: Tracing;
}

/**
 * The step to blame for an exception: the node that threw it, when the pipeline says so.
 * Otherwise (an error between nodes) the step after the last finished one, in PIPELINE_STEPS
 * order; that guess is only right while the graph has no loops.
 */
function failedStep(error: unknown, lastStep: PipelineStep | null): PipelineStep | null {
  if (error instanceof PipelineStepError) return error.step;
  const next = lastStep === null ? 0 : PIPELINE_STEPS.indexOf(lastStep) + 1;
  return PIPELINE_STEPS[next] ?? null;
}

/** The run's results as trace scores, so Langfuse can chart them by prompt version, tone and model. */
function scoreRun(score: ScoreTrace, event: StepEvent): void {
  if (event.step === "validate") {
    score("validator_score", event.data.score);
    score("validation_passed", event.data.passed === null ? null : Number(event.data.passed));
  }
  if (event.step === "judge") {
    score("judge_overall", event.data.overall);
  }
}

export function createProcessor(deps: ProcessorDeps) {
  const tracing = deps.tracing ?? noTracing;
  return async function processGeneration(job: Job<GenerationJobData>): Promise<void> {
    const { generationId } = job.data;
    const attempt = job.attemptsMade + 1; // attemptsMade counts earlier attempts only.
    const log = deps.logger.child({ generationId, jobId: job.id, attempt });

    const input = await deps.repo.findRunInput(generationId);
    if (!input) throw new UnrecoverableError(`Generation ${generationId} does not exist`);
    if (isTerminalStatus(input.status)) {
      log.warn({ status: input.status }, "Generation already finished; skipping duplicate job");
      return;
    }

    await deps.repo.markRunning(generationId, {
      attempt,
      agentModel: deps.models.agent,
      judgeModel: deps.models.judge,
    });
    log.info({ topic: input.topic, promptVersion: input.promptVersion }, "Pipeline started");

    const trace = {
      name: "generate-post",
      userId: input.userId,
      sessionId: input.id,
      tags: [input.promptVersion, input.source.toLowerCase(), input.tone, input.postType],
      metadata: { generationId, attempt: String(attempt), agentModel: deps.models.agent },
    };
    await tracing.trace(trace, (score) => runPipeline(job, input, attempt, log, score));
  };

  async function runPipeline(
    job: Job<GenerationJobData>,
    input: RunInput,
    attempt: number,
    log: Logger,
    score: ScoreTrace,
  ): Promise<void> {
    const generationId = input.id;
    let issues: PipelineIssue[] = [];
    let lastStep: PipelineStep | null = null;
    let wrote = false;
    try {
      const events = deps.pipeline.run({
        runId: input.id,
        userId: input.userId,
        topic: input.topic,
        tone: input.tone,
        postType: input.postType,
        promptVersion: input.promptVersion,
      });
      for await (const event of events) {
        issues = event.issues;
        lastStep = event.step;
        if (event.step === "write") wrote = event.data !== null;
        // Persist first, then notify: a browser that reconnects always finds the step in Postgres.
        await deps.repo.saveStep(generationId, event);
        await job.updateProgress(event);
        scoreRun(score, event);
        log.info(
          { step: event.step, iteration: event.iteration, issues: event.issues.length },
          "Step finished",
        );
      }
      if (!wrote) {
        const writerIssue = issues.find((entry) => entry.code === "WRITER_FAILED");
        throw new RunFailure({ code: "WRITER_FAILED", step: "write", detail: writerIssue?.detail ?? null });
      }
      log.info("Pipeline finished");
    } catch (error) {
      const failure: GenerationFailure =
        error instanceof RunFailure
          ? error.failure
          : { code: "PIPELINE_ERROR", step: failedStep(error, lastStep), detail: describeError(error) };
      const finalAttempt = error instanceof UnrecoverableError || attempt >= (job.opts.attempts ?? 1);
      // Record the failure before BullMQ announces it, so the API's final snapshot is correct.
      if (finalAttempt) await deps.repo.fail(generationId, failure, issues);
      log.error({ err: error, failure, finalAttempt }, "Pipeline failed");
      throw error;
    }
  }
}
