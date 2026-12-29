import {
  API_TOKEN_QUERY_PARAM,
  API_UNREACHABLE,
  apiPaths,
  joinUrl,
  type ApiErrorBody,
  type ApiSuccess,
  type GenerationSummary,
  type PostType,
  type Tone,
} from "@studio/shared";
import { ApiError, requestJson } from "./http";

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

/** POSTs with the cached API token; a token can expire between the check and the request, so retry once with a new one. */
async function postWithToken<T>(apiUrl: string, path: string, body?: unknown): Promise<T> {
  const post = async (refresh: boolean) =>
    requestJson<T>(apiUrl, path, {
      method: "POST",
      ...(body === undefined ? {} : { body }),
      token: await getApiToken({ refresh }),
    });
  try {
    return await post(false);
  } catch (error) {
    if (error instanceof ApiError && error.code === "UNAUTHENTICATED") return post(true);
    throw error;
  }
}

export function createGeneration(apiUrl: string, body: NewGeneration): Promise<GenerationSummary> {
  return postWithToken<GenerationSummary>(apiUrl, apiPaths.generations(), body);
}

/** Starts a failed run again as a new run with the same inputs; resolves to the new run. */
export function retryGeneration(apiUrl: string, id: string): Promise<GenerationSummary> {
  return postWithToken<GenerationSummary>(apiUrl, apiPaths.retryGeneration(id));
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
