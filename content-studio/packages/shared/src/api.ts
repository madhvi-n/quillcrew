/**
 * The HTTP and queue contract between web, api and worker. Paths are built
 * here so no app spells a URL by hand.
 */

export const API_PREFIX = "/v1";
export const HEALTH_PATH = "/health";
/** Public share-link routes. Registered outside the authenticated /v1 scope. */
export const SHARED_PREFIX = `${API_PREFIX}/shared`;

export const apiPaths = {
  catalog: () => `${API_PREFIX}/catalog`,
  generations: () => `${API_PREFIX}/generations`,
  generation: (id: string) => `${API_PREFIX}/generations/${encodeURIComponent(id)}`,
  generationEvents: (id: string) => `${API_PREFIX}/generations/${encodeURIComponent(id)}/events`,
  retryGeneration: (id: string) => `${API_PREFIX}/generations/${encodeURIComponent(id)}/retry`,
  versions: (id: string) => `${API_PREFIX}/generations/${encodeURIComponent(id)}/versions`,
  improveVersion: (id: string, versionId: string) =>
    `${API_PREFIX}/generations/${encodeURIComponent(id)}/versions/${encodeURIComponent(versionId)}/improve`,
  shares: (id: string) => `${API_PREFIX}/generations/${encodeURIComponent(id)}/shares`,
  share: (id: string, shareId: string) =>
    `${API_PREFIX}/generations/${encodeURIComponent(id)}/shares/${encodeURIComponent(shareId)}`,
  suggestions: (id: string) => `${API_PREFIX}/generations/${encodeURIComponent(id)}/suggestions`,
  suggestion: (id: string, suggestionId: string) =>
    `${API_PREFIX}/generations/${encodeURIComponent(id)}/suggestions/${encodeURIComponent(suggestionId)}`,
  /** Public (no sign-in): the post behind a share link. */
  sharedPost: (token: string) => `${SHARED_PREFIX}/${encodeURIComponent(token)}`,
  /** Public (no sign-in): leave a suggestion through a share link. */
  sharedSuggestions: (token: string) => `${SHARED_PREFIX}/${encodeURIComponent(token)}/suggestions`,
  insights: () => `${API_PREFIX}/insights`,
  prompts: () => `${API_PREFIX}/prompts`,
  promptVersion: (version: string) => `${API_PREFIX}/prompts/${encodeURIComponent(version)}`,
} as const;

/** Server-Sent Event names on GET /v1/generations/:id/events. */
export const STREAM_EVENTS = {
  /** Full GenerationDetail. Sent on connect and again when the run finishes. */
  snapshot: "snapshot",
  /** A StepEvent: one pipeline node finished. */
  step: "step",
  /** A StreamEndEvent. The server closes the stream right after it. */
  end: "end",
} as const;

/** BullMQ job names. The queue name itself is configuration (QUEUE_NAME). */
export const GENERATION_JOB_NAME = "generate-post";
/** Rewrites a post version from the author's feedback (jobId = the new version's id). */
export const IMPROVE_VERSION_JOB_NAME = "improve-version";

/** The job payload is just a pointer; Postgres holds the input. */
export interface GenerationJobData {
  generationId: string;
}

export interface ImproveVersionJobData {
  versionId: string;
}

/** Every payload on the queue; the job name says which one it is. */
export type StudioJobData = GenerationJobData | ImproveVersionJobData;

/** Joins a base URL (which may carry a path prefix) with an API path. */
export function joinUrl(base: string, path: string): string {
  return `${base.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;
}
