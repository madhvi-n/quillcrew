import {
  API_TOKEN_QUERY_PARAM,
  API_UNREACHABLE,
  apiPaths,
  joinUrl,
  type ApiErrorBody,
  type ApiSuccess,
  type CreateSuggestionBody,
  type CreatedPostShare,
  type GenerationSummary,
  type PostShare,
  type PostSuggestion,
  type PostType,
  type PostVersion,
  type Tone,
} from "@studio/shared";
import { ApiError, requestJson, type RequestOptions } from "./http";

export interface NewGeneration {
  topic: string;
  tone: Tone;
  postType: PostType;
  promptVersion?: string;
}

/** Same-origin route handler that mints API tokens for the signed-in user (app/api/session-token). */
const SESSION_TOKEN_PATH = "/api/session-token";
/** Fetch a new token this long before the cached one expires. */
const REFRESH_MARGIN_MS = 60_000;

let cachedToken: { token: string; expiresAt: number } | null = null;
let pendingToken: Promise<string> | null = null;

/**
 * The API token for browser-side calls, cached in memory until shortly before
 * it expires. `refresh` skips the cache (e.g. after the API rejected a token).
 */
export function getApiToken({ refresh = false } = {}): Promise<string> {
  if (!refresh && cachedToken && cachedToken.expiresAt - REFRESH_MARGIN_MS > Date.now()) {
    return Promise.resolve(cachedToken.token);
  }
  pendingToken ??= fetchApiToken().finally(() => (pendingToken = null));
  return pendingToken;
}

async function fetchApiToken(): Promise<string> {
  let response: Response;
  try {
    response = await fetch(SESSION_TOKEN_PATH, {
      cache: "no-store",
      headers: { accept: "application/json" },
    });
  } catch (error) {
    throw new ApiError(API_UNREACHABLE, 0, error instanceof Error ? error.message : String(error));
  }
  const body = (await response.json().catch(() => null)) as
    ApiSuccess<{ token: string; expiresAt: number }> | ApiErrorBody | null;
  if (!response.ok || !body || !("data" in body)) {
    cachedToken = null;
    throw new ApiError("UNAUTHENTICATED", response.status, "Sign in required");
  }
  cachedToken = body.data;
  return body.data.token;
}

/** Calls the API with the cached API token; a token can expire between the check and the request, so retry once with a new one. */
async function sendWithToken<T>(
  apiUrl: string,
  path: string,
  options: { method?: RequestOptions["method"]; body?: unknown } = {},
): Promise<T> {
  const send = async (refresh: boolean) =>
    requestJson<T>(apiUrl, path, {
      method: options.method ?? "POST",
      ...(options.body === undefined ? {} : { body: options.body }),
      token: await getApiToken({ refresh }),
    });
  try {
    return await send(false);
  } catch (error) {
    if (error instanceof ApiError && error.code === "UNAUTHENTICATED") return send(true);
    throw error;
  }
}

function postWithToken<T>(apiUrl: string, path: string, body?: unknown): Promise<T> {
  return sendWithToken<T>(apiUrl, path, { method: "POST", body });
}

export function createGeneration(apiUrl: string, body: NewGeneration): Promise<GenerationSummary> {
  return postWithToken<GenerationSummary>(apiUrl, apiPaths.generations(), body);
}

/** Starts a failed run again as a new run with the same inputs; resolves to the new run. */
export function retryGeneration(apiUrl: string, id: string): Promise<GenerationSummary> {
  return postWithToken<GenerationSummary>(apiUrl, apiPaths.retryGeneration(id));
}

/** Saves a manual edit as a new version. */
export function createVersion(
  apiUrl: string,
  runId: string,
  body: { content: string; basedOnVersionId?: string },
): Promise<PostVersion> {
  return postWithToken<PostVersion>(apiUrl, apiPaths.versions(runId), body);
}

/** Queues the writer to improve a version from feedback; resolves to the new, queued version. */
export function improveVersion(
  apiUrl: string,
  runId: string,
  versionId: string,
  feedback: string,
): Promise<PostVersion> {
  return postWithToken<PostVersion>(apiUrl, apiPaths.improveVersion(runId, versionId), { feedback });
}

/** Creates a share link (revoking the previous one). The token is only ever returned here. */
export function createShare(apiUrl: string, runId: string): Promise<CreatedPostShare> {
  return postWithToken<CreatedPostShare>(apiUrl, apiPaths.shares(runId));
}

export function revokeShare(apiUrl: string, runId: string, shareId: string): Promise<PostShare> {
  return sendWithToken<PostShare>(apiUrl, apiPaths.share(runId, shareId), { method: "DELETE" });
}

export function setSuggestionResolved(
  apiUrl: string,
  runId: string,
  suggestionId: string,
  resolved: boolean,
): Promise<PostSuggestion> {
  return sendWithToken<PostSuggestion>(apiUrl, apiPaths.suggestion(runId, suggestionId), {
    method: "PATCH",
    body: { resolved },
  });
}

/** Public: a visitor with a share link leaves a suggestion. No sign-in, so no token. */
export function submitSuggestion(
  apiUrl: string,
  token: string,
  body: CreateSuggestionBody,
): Promise<{ createdAt: string }> {
  return requestJson<{ createdAt: string }>(apiUrl, apiPaths.sharedSuggestions(token), {
    method: "POST",
    body,
  });
}

export function generationEventsUrl(apiUrl: string, id: string): string {
  return joinUrl(apiUrl, apiPaths.generationEvents(id));
}

/**
 * EventSource cannot send an Authorization header, so the live-updates route
 * takes the token as a query parameter instead (the API keeps it out of its logs).
 */
export function withApiToken(url: string, token: string): string {
  const withToken = new URL(url);
  withToken.searchParams.set(API_TOKEN_QUERY_PARAM, token);
  return withToken.toString();
}
