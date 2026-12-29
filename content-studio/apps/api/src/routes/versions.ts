import {
  IMPROVE_VERSION_JOB_NAME,
  apiPaths,
  createVersionBodySchema,
  describeError,
  generationParamsSchema,
  improveVersionBodySchema,
  versionParamsSchema,
  type ApiSuccess,
  type PostVersion,
} from "@studio/shared";
import type { FastifyPluginAsync } from "fastify";
import type { AppDeps } from "../deps";
import { AppError, notFound } from "../lib/errors";
import { findOwnedRun, requireSucceeded } from "../lib/runs";

/**
 * Versions of a successful run's post. Version 1 is the run's own post (the worker creates it);
 * the author adds EDITED versions by hand and IMPROVED ones by giving the writer feedback.
 */
export function versionRoutes({ config, repo, versions, queue, prompts }: AppDeps): FastifyPluginAsync {
  // Improving spends model credits like a new run, so it shares the create limit.
  const postRateLimit = { rateLimit: { max: config.rateLimit.max, timeWindow: config.rateLimit.windowMs } };

  return async (app) => {
    app.get("/generations/:id/versions", async (request): Promise<ApiSuccess<PostVersion[]>> => {
      const { id } = generationParamsSchema.parse(request.params);
      await findOwnedRun(repo, request, id);
      return { data: await versions.list(id) };
    });

    /** A manual edit. Saved as a new version; earlier versions never change. */
    app.post("/generations/:id/versions", async (request, reply) => {
      const { id } = generationParamsSchema.parse(request.params);
      const { user, run } = await findOwnedRun(repo, request, id);
      requireSucceeded(run);
      const body = createVersionBodySchema.parse(request.body);
      if (body.basedOnVersionId && !(await versions.findById(id, body.basedOnVersionId))) {
        throw notFound("Version");
      }
      const version = await versions.createEdited({
        generationId: id,
        userId: user.id,
        content: body.content,
        basedOnVersionId: body.basedOnVersionId ?? null,
      });
      const payload: ApiSuccess<PostVersion> = { data: version };
      return reply.code(201).header("location", apiPaths.versions(id)).send(payload);
    });

    /**
     * Queues the writer to rewrite a version from the author's feedback, then validate and judge
     * it. The new version is QUEUED until the worker finishes; jobId = its id, so enqueueing is
     * idempotent. A version that can't be queued is marked failed and reported as 503.
     */
    app.post(
      "/generations/:id/versions/:versionId/improve",
      { config: postRateLimit },
      async (request, reply) => {
        const { id, versionId } = versionParamsSchema.parse(request.params);
        const { user, run } = await findOwnedRun(repo, request, id);
        requireSucceeded(run);
        const { feedback } = improveVersionBodySchema.parse(request.body);
        const base = await versions.findById(id, versionId);
        if (!base) throw notFound("Version");
        if (base.status !== "SUCCEEDED" || base.content === null) {
          throw new AppError(
            "NOT_EDITABLE",
            409,
            `Only successful versions can be improved (this one is ${base.status})`,
          );
        }
        if (!(await prompts.hasVersion(run.promptVersion))) {
          throw new AppError(
            "PROMPT_VERSION_NOT_FOUND",
            422,
            `Prompt version "${run.promptVersion}" does not exist`,
          );
        }

        const version = await versions.createImproved({
          generationId: id,
          userId: user.id,
          feedback,
          basedOnVersionId: base.id,
        });
        try {
          await queue.add(IMPROVE_VERSION_JOB_NAME, { versionId: version.id }, { jobId: version.id });
        } catch (error) {
          request.log.error({ err: error, versionId: version.id }, "Could not enqueue improvement");
          await versions
            .fail(version.id, { code: "ENQUEUE_FAILED", detail: describeError(error) })
            .catch((failError: unknown) =>
              request.log.error({ err: failError }, "Could not mark version failed"),
            );
          throw new AppError("QUEUE_UNAVAILABLE", 503, "The job queue is unavailable; try again shortly");
        }
        const payload: ApiSuccess<PostVersion> = { data: version };
        return reply.code(202).header("location", apiPaths.versions(id)).send(payload);
      },
    );
  };
}
