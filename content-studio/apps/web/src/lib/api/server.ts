import "server-only";
import {
  apiPaths,
  type Catalog,
  type GenerationDetail,
  type GenerationSummary,
  type Insights,
  type Page,
  type PostShare,
  type PostSuggestion,
  type PostVersion,
  type PromptVersionDetail,
  type PromptVersionSummary,
  type SharedPost,
} from "@studio/shared";
import { cache } from "react";
import { auth } from "@/auth";
import { tokenForSession } from "../api-token";
import { getConfig } from "../config";
import { ApiError, requestJson, type RequestOptions } from "./http";

/** One API token per server request, for the signed-in user. */
const apiToken = cache(async (): Promise<string> => {
  const token = await tokenForSession(await auth());
  // The proxy redirects signed-out visitors, so this only happens if a session ends mid-request.
  if (!token) throw new ApiError("UNAUTHENTICATED", 401, "Sign in required");
  return token.token;
});

/**
 * Server renders stop waiting after this long. A cold API can take a minute to start; the page then
 * shows API_UNREACHABLE and the browser-side API status check re-renders it once the API is up.
 */
const SERVER_TIMEOUT_MS = 15_000;

async function get<T>(path: string, query?: RequestOptions["query"]): Promise<T> {
  // Live data: never cached by Next.js.
  return requestJson<T>(getConfig().internalApiUrl, path, {
    cache: "no-store",
    signal: AbortSignal.timeout(SERVER_TIMEOUT_MS),
    token: await apiToken(),
    ...(query ? { query } : {}),
  });
}

/** For pages anyone may open (share links): no token, so nothing of the viewer's account is used. */
async function getPublic<T>(path: string): Promise<T> {
  return requestJson<T>(getConfig().internalApiUrl, path, {
    cache: "no-store",
    signal: AbortSignal.timeout(SERVER_TIMEOUT_MS),
  });
}

export interface GenerationFilters {
  status?: string;
  tone?: string;
  postType?: string;
  q?: string;
  cursor?: string;
  limit: number;
}

// React's cache() de-duplicates identical calls within one request
// (for example generateMetadata and the page both loading the same run).
export const serverApi = {
  catalog: cache(() => get<Catalog>(apiPaths.catalog())),
  generations: (filters: GenerationFilters) =>
    get<Page<GenerationSummary>>(apiPaths.generations(), { ...filters }),
  generation: cache((id: string) => get<GenerationDetail>(apiPaths.generation(id))),
  versions: (id: string) => get<PostVersion[]>(apiPaths.versions(id)),
  shares: (id: string) => get<PostShare[]>(apiPaths.shares(id)),
  suggestions: (id: string) => get<PostSuggestion[]>(apiPaths.suggestions(id)),
  insights: cache(() => get<Insights>(apiPaths.insights(), { tz: getConfig().timeZone })),
  prompts: cache(() => get<PromptVersionSummary[]>(apiPaths.prompts())),
  promptVersion: cache((version: string) => get<PromptVersionDetail>(apiPaths.promptVersion(version))),
};

/** Pages that need no sign-in. */
export const publicApi = {
  sharedPost: cache((token: string) => getPublic<SharedPost>(apiPaths.sharedPost(token))),
};
