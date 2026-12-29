import {
  createSuggestionBodySchema,
  generationParamsSchema,
  shareParamsSchema,
  shareTokenParamsSchema,
  suggestionParamsSchema,
  updateSuggestionBodySchema,
  type ApiSuccess,
  type CreatedPostShare,
  type PostShare,
  type PostSuggestion,
  type SharedPost,
} from "@studio/shared";
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import type { AppDeps } from "../deps";
import { notFound } from "../lib/errors";
import { findOwnedRun, requireSucceeded } from "../lib/runs";
import { createShareToken, hashShareToken } from "../lib/share-token";

/** Anyone with a link can post, so suggestions are limited tightly, per IP. */
export const PUBLIC_SUGGESTION_RATE_LIMIT = { max: 5, timeWindow: 60_000 } as const;
/** Reads are cheap, but there is no reason to allow scanning for tokens either. */
export const PUBLIC_READ_RATE_LIMIT = { max: 60, timeWindow: 60_000 } as const;

/** The owner's side: create and revoke links, read and resolve the suggestions they collect. */
export function shareRoutes({ repo, shares }: AppDeps): FastifyPluginAsync {
  return async (app) => {
    /** Returns the token once; only its hash is stored. Creating a link revokes the run's previous one. */
    app.post("/generations/:id/shares", async (request, reply) => {
      const { id } = generationParamsSchema.parse(request.params);
      const { user, run } = await findOwnedRun(repo, request, id);
      requireSucceeded(run);
      const { token, tokenHash } = createShareToken();
      const share = await shares.create({ generationId: id, userId: user.id, tokenHash });
      const payload: ApiSuccess<CreatedPostShare> = { data: { ...share, token } };
      return reply.code(201).send(payload);
    });

    app.get("/generations/:id/shares", async (request): Promise<ApiSuccess<PostShare[]>> => {
      const { id } = generationParamsSchema.parse(request.params);
      await findOwnedRun(repo, request, id);
      return { data: await shares.list(id) };
    });

    app.delete("/generations/:id/shares/:shareId", async (request): Promise<ApiSuccess<PostShare>> => {
      const { id, shareId } = shareParamsSchema.parse(request.params);
      await findOwnedRun(repo, request, id);
      const share = await shares.revoke(id, shareId);
      if (!share) throw notFound("Share link");
      return { data: share };
    });

    app.get("/generations/:id/suggestions", async (request): Promise<ApiSuccess<PostSuggestion[]>> => {
      const { id } = generationParamsSchema.parse(request.params);
      await findOwnedRun(repo, request, id);
      return { data: await shares.listSuggestions(id) };
    });

    app.patch(
      "/generations/:id/suggestions/:suggestionId",
      async (request): Promise<ApiSuccess<PostSuggestion>> => {
        const { id, suggestionId } = suggestionParamsSchema.parse(request.params);
        await findOwnedRun(repo, request, id);
        const { resolved } = updateSuggestionBodySchema.parse(request.body);
        const suggestion = await shares.setSuggestionResolved(id, suggestionId, resolved);
        if (!suggestion) throw notFound("Suggestion");
        return { data: suggestion };
      },
    );
  };
}

/**
 * The public side, registered OUTSIDE the authenticated /v1 scope: no sign-in. A visitor sees
 * the run's topic, tone, post type and latest successful version, nothing about the owner,
 * the scores or the research. An unknown, malformed or revoked token is a plain 404.
 */
export function publicShareRoutes({ shares }: AppDeps): FastifyPluginAsync {
  async function findShare(request: FastifyRequest) {
    const params = shareTokenParamsSchema.safeParse(request.params);
    if (!params.success) throw notFound("Share link");
    const share = await shares.findActiveByTokenHash(hashShareToken(params.data.token));
    if (!share) throw notFound("Share link");
    const shared = await shares.findSharedPost(share.generationId);
    if (!shared) throw notFound("Share link");
    return { share, shared };
  }

  /** Links are private by intent: keep them out of caches and search engines. */
  const privateResponse = (reply: FastifyReply) =>
    reply.header("cache-control", "no-store").header("x-robots-tag", "noindex, nofollow");

  return async (app) => {
    app.get(
      "/:token",
      { config: { rateLimit: PUBLIC_READ_RATE_LIMIT } },
      async (request, reply): Promise<ApiSuccess<SharedPost>> => {
        const { shared } = await findShare(request);
        privateResponse(reply);
        return { data: shared.post };
      },
    );

    app.post(
      "/:token/suggestions",
      { config: { rateLimit: PUBLIC_SUGGESTION_RATE_LIMIT } },
      async (request, reply) => {
        const { share, shared } = await findShare(request);
        const body = createSuggestionBodySchema.parse(request.body);
        const suggestion = await shares.addSuggestion({
          shareId: share.id,
          generationId: share.generationId,
          versionId: shared.versionId,
          authorName: body.authorName ?? null,
          body: body.body,
        });
        const payload: ApiSuccess<{ createdAt: string }> = { data: { createdAt: suggestion.createdAt } };
        return privateResponse(reply).code(201).send(payload);
      },
    );
  };
}
