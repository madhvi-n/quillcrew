import type { GenerationDetail } from "@studio/shared";
import type { FastifyRequest } from "fastify";
import type { AppDeps } from "../deps";
import { requireUser, type AuthUser } from "./auth";
import { AppError, notFound } from "./errors";

/** The caller and one of their runs. Another user's run is a 404, never a 403. */
export async function findOwnedRun(
  repo: AppDeps["repo"],
  request: FastifyRequest,
  id: string,
): Promise<{ user: AuthUser; run: GenerationDetail }> {
  const user = requireUser(request);
  const run = await repo.findById(id, { userId: user.id });
  if (!run) throw notFound("Generation");
  return { user, run };
}

/** Versions, improvements and share links need a finished post: 409 NOT_EDITABLE otherwise. */
export function requireSucceeded(run: GenerationDetail): void {
  if (run.status !== "SUCCEEDED") {
    throw new AppError(
      "NOT_EDITABLE",
      409,
      `Only successful runs have a post to change (this one is ${run.status})`,
    );
  }
}
