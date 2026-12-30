export class PromptVersionNotFoundError extends Error {
  override readonly name = "PromptVersionNotFoundError";
  constructor(readonly version: string) {
    super(`Prompt version "${version}" does not exist`);
  }
}

export class PromptFileError extends Error {
  override readonly name = "PromptFileError";
  constructor(
    readonly version: string,
    readonly file: string,
    reason: string,
  ) {
    super(`prompts/${version}/${file}: ${reason}`);
  }
}

import { describeError, type PipelineStep } from "@studio/shared";

export { describeError };

/**
 * An exception that escaped a graph node, tagged with that node. Once the graph loops, the
 * failing step can't be worked out from the last finished step, so the node says which it was.
 */
export class PipelineStepError extends Error {
  override readonly name = "PipelineStepError";
  constructor(
    readonly step: PipelineStep,
    cause: unknown,
  ) {
    super(describeError(cause), { cause });
  }
}
