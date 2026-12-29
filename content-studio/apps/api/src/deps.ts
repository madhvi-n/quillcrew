import type {
  GenerationRepository,
  PostVersionRepository,
  ShareRepository,
  UserRepository,
} from "@studio/db";
import type { PromptStore } from "@studio/pipeline/prompts";
import type { StudioJobData } from "@studio/shared";
import type { Queue } from "bullmq";
import type { Redis } from "ioredis";
import type { ApiConfig } from "./config";
import type { GenerationEventHub } from "./lib/event-hub";

/** Everything a route needs, injected so routes are testable without real infrastructure. */
export interface AppDeps {
  config: ApiConfig;
  repo: GenerationRepository;
  /** Creates the caller's user row on first sight (see lib/auth.ts). */
  users: Pick<UserRepository, "upsertByEmail">;
  /** Post versions of successful runs (edits and AI improvements). */
  versions: Pick<PostVersionRepository, "list" | "findById" | "createEdited" | "createImproved" | "fail">;
  /** Share links and the suggestions left through them. */
  shares: Pick<
    ShareRepository,
    | "create"
    | "list"
    | "revoke"
    | "findActiveByTokenHash"
    | "findSharedPost"
    | "addSuggestion"
    | "listSuggestions"
    | "setSuggestionResolved"
  >;
  queue: Pick<Queue<StudioJobData>, "add">;
  hub: Pick<GenerationEventHub, "subscribe">;
  prompts: Pick<PromptStore, "listVersions" | "hasVersion" | "listFiles" | "readFiles">;
  redis: Pick<Redis, "ping">;
  /** Shared rate-limit counters across API instances; in-process counters when omitted. */
  rateLimitRedis?: Redis;
}
