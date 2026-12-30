/**
 * Shared fakes for the route tests (`*.test.ts`): no Postgres, Redis or queue.
 * Each fake keeps its rows in memory and implements only what the routes call.
 */
import { randomUUID } from "node:crypto";
import {
  API_TOKEN_AUDIENCE,
  API_TOKEN_ISSUER,
  type GenerationDetail,
  type GenerationStatus,
  type PostShare,
  type PostSuggestion,
  type PostVersion,
  type PostVersionFailure,
} from "@studio/shared";
import { SignJWT } from "jose";
import type { ApiConfig } from "./config";
import type { AppDeps } from "./deps";

export const testConfig: ApiConfig = {
  nodeEnv: "test",
  log: { level: "silent", pretty: false },
  server: { host: "127.0.0.1", port: 0, trustProxy: false, corsOrigins: [], bodyLimit: 16_384 },
  auth: { secret: "test-secret-that-is-at-least-32-characters-long" },
  databaseUrl: "postgresql://unused",
  redisUrl: "redis://unused",
  queue: { name: "test", prefix: "test", attempts: 1, backoffMs: 0, keepCompleted: 0, keepFailed: 0 },
  prompts: { dir: "/unused", defaultVersion: "v1", cache: false },
  limits: { topicMaxLength: 50, searchMaxLength: 200, pageSizeDefault: 20, pageSizeMax: 100 },
  rateLimit: { max: 1_000, windowMs: 60_000 },
  sse: { heartbeatMs: 15_000, retryMs: 3_000 },
  insights: { trendDays: 30, defaultTimeZone: "UTC" },
  shutdownTimeoutMs: 1_000,
};

/** Mints a token the way the web app does (lib/api-token.ts there). */
export function mintToken(
  email: string,
  overrides: { secret?: string; expiresIn?: string | number; audience?: string } = {},
): Promise<string> {
  return new SignJWT({ name: email.split("@")[0] ?? null })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(email)
    .setIssuer(API_TOKEN_ISSUER)
    .setAudience(overrides.audience ?? API_TOKEN_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(overrides.expiresIn ?? "5m")
    .sign(new TextEncoder().encode(overrides.secret ?? testConfig.auth.secret));
}

/** In-memory users table: one id per email, like the upsert in @studio/db. */
export function fakeUsers() {
  const ids = new Map<string, string>();
  const upserts: string[] = [];
  const users: AppDeps["users"] = {
    async upsertByEmail({ email, name }) {
      upserts.push(email);
      let id = ids.get(email);
      if (!id) ids.set(email, (id = randomUUID()));
      return { id, email, name: name ?? null };
    },
  };
  return { users, ids, upserts };
}

export function fakeQueue() {
  const added: { name: string; data: unknown; opts: unknown }[] = [];
  let down = false;
  const queue: AppDeps["queue"] = {
    add: (async (name: string, data: unknown, opts: unknown) => {
      if (down) throw new Error("Connection is closed.");
      added.push({ name, data, opts });
      return {};
    }) as unknown as AppDeps["queue"]["add"],
  };
  return { queue, added, setDown: (value: boolean) => (down = value) };
}

export const testPrompts: AppDeps["prompts"] = {
  listVersions: async () => ["v1"],
  hasVersion: async (version) => version === "v1",
  listFiles: async () => [],
  readFiles: async () => [],
};

export function runDetail(overrides: Partial<GenerationDetail> = {}): GenerationDetail {
  return {
    id: randomUUID(),
    status: "SUCCEEDED",
    source: "STUDIO",
    currentStep: "memory",
    topic: "Shipping on Fridays",
    tone: "casual",
    postType: "story",
    promptVersion: "v1",
    hook: "Hook",
    validatorScore: 8,
    judgeScore: 7.5,
    createdAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    attempts: 1,
    agentModel: "agent-model",
    judgeModel: "judge-model",
    research: null,
    post: { content: "Hook\n\nBody.", hook: "Hook", wordCount: 2, factsUsed: [] },
    validation: null,
    judge: null,
    issues: [],
    failure: null,
    startedAt: new Date().toISOString(),
    steps: [],
    ...overrides,
  };
}

interface ShareRow extends PostShare {
  generationId: string;
  userId: string;
  tokenHash: string;
}

interface SuggestionRow extends PostSuggestion {
  shareId: string;
  generationId: string;
}

/**
 * Runs, post versions, share links and suggestions in memory, with the same
 * scoping rules as the Prisma repositories.
 */
export function fakeStore() {
  const runs = new Map<string, GenerationDetail>();
  const owners = new Map<string, string>();
  const versionRows: PostVersion[] = [];
  const versionFailures: { id: string; failure: PostVersionFailure }[] = [];
  const shareRows: ShareRow[] = [];
  const suggestionRows: SuggestionRow[] = [];

  const repo = {
    async findById(id: string, scope: { userId?: string } = {}) {
      if (scope.userId && owners.get(id) !== scope.userId) return null;
      return runs.get(id) ?? null;
    },
    async ping() {},
  } as unknown as AppDeps["repo"];

  function addVersion(
    generationId: string,
    fields: Partial<PostVersion> & Pick<PostVersion, "source" | "status">,
  ): PostVersion {
    const now = new Date().toISOString();
    const number =
      Math.max(0, ...versionRows.filter((v) => v.generationId === generationId).map((v) => v.number)) + 1;
    const version: PostVersion = {
      id: randomUUID(),
      generationId,
      number,
      content: null,
      hook: null,
      wordCount: null,
      feedback: null,
      basedOnVersionId: null,
      validatorScore: null,
      judgeScore: null,
      validation: null,
      judge: null,
      issues: [],
      failure: null,
      agentModel: null,
      judgeModel: null,
      createdAt: now,
      updatedAt: now,
      ...fields,
    };
    versionRows.push(version);
    return version;
  }

  const versions: AppDeps["versions"] = {
    async list(generationId) {
      return versionRows.filter((v) => v.generationId === generationId).sort((a, b) => b.number - a.number);
    },
    async findById(generationId, versionId) {
      return versionRows.find((v) => v.id === versionId && v.generationId === generationId) ?? null;
    },
    async createEdited({ generationId, content, basedOnVersionId }) {
      return addVersion(generationId, { source: "EDITED", status: "SUCCEEDED", content, basedOnVersionId });
    },
    async createImproved({ generationId, feedback, basedOnVersionId }) {
      return addVersion(generationId, { source: "IMPROVED", status: "QUEUED", feedback, basedOnVersionId });
    },
    async fail(versionId, failure) {
      versionFailures.push({ id: versionId, failure });
      const version = versionRows.find((v) => v.id === versionId);
      if (version) Object.assign(version, { status: "FAILED", failure });
      return true;
    },
  };

  const latestSucceeded = (generationId: string) =>
    versionRows
      .filter((v) => v.generationId === generationId && v.status === "SUCCEEDED" && v.content !== null)
      .sort((a, b) => b.number - a.number)[0];

  const toSuggestion = ({ shareId: _s, generationId: _g, ...suggestion }: SuggestionRow): PostSuggestion => ({
    ...suggestion,
    versionNumber: versionRows.find((v) => v.id === suggestion.versionId)?.number ?? null,
  });
  const toShare = ({ id, createdAt, revokedAt }: ShareRow): PostShare => ({ id, createdAt, revokedAt });

  const shares: AppDeps["shares"] = {
    async create({ generationId, userId, tokenHash }) {
      const now = new Date().toISOString();
      for (const row of shareRows)
        if (row.generationId === generationId && !row.revokedAt) row.revokedAt = now;
      const row: ShareRow = {
        id: randomUUID(),
        generationId,
        userId,
        tokenHash,
        createdAt: now,
        revokedAt: null,
      };
      shareRows.push(row);
      return toShare(row);
    },
    async list(generationId) {
      return shareRows.filter((row) => row.generationId === generationId).map(toShare);
    },
    async revoke(generationId, shareId) {
      const row = shareRows.find(
        (candidate) => candidate.id === shareId && candidate.generationId === generationId,
      );
      if (!row) return null;
      row.revokedAt ??= new Date().toISOString();
      return toShare(row);
    },
    async findActiveByTokenHash(tokenHash) {
      const row = shareRows.find((candidate) => candidate.tokenHash === tokenHash && !candidate.revokedAt);
      return row && runs.get(row.generationId)?.status === "SUCCEEDED"
        ? { id: row.id, generationId: row.generationId }
        : null;
    },
    async findSharedPost(generationId) {
      const run = runs.get(generationId);
      if (!run) return null;
      const latest = latestSucceeded(generationId);
      return {
        post: {
          topic: run.topic,
          tone: run.tone,
          postType: run.postType,
          version: latest?.content ? { number: latest.number, content: latest.content } : null,
        },
        versionId: latest?.id ?? null,
      };
    },
    async addSuggestion(input) {
      const row: SuggestionRow = {
        ...input,
        id: randomUUID(),
        versionNumber: null,
        createdAt: new Date().toISOString(),
        resolvedAt: null,
      };
      suggestionRows.push(row);
      return toSuggestion(row);
    },
    async listSuggestions(generationId) {
      return suggestionRows.filter((row) => row.generationId === generationId).map(toSuggestion);
    },
    async setSuggestionResolved(generationId, suggestionId, resolved) {
      const row = suggestionRows.find(
        (candidate) => candidate.id === suggestionId && candidate.generationId === generationId,
      );
      if (!row) return null;
      row.resolvedAt = resolved ? new Date().toISOString() : null;
      return toSuggestion(row);
    },
  };

  /** Adds a run owned by `userId` (SUCCEEDED with version 1 unless told otherwise). */
  function seedRun(userId: string, status: GenerationStatus = "SUCCEEDED"): GenerationDetail {
    const run = runDetail({ status });
    runs.set(run.id, run);
    owners.set(run.id, userId);
    if (status === "SUCCEEDED") {
      addVersion(run.id, { source: "GENERATED", status: "SUCCEEDED", content: run.post?.content ?? null });
    }
    return run;
  }

  function reset() {
    runs.clear();
    owners.clear();
    versionRows.length = 0;
    versionFailures.length = 0;
    shareRows.length = 0;
    suggestionRows.length = 0;
  }

  return {
    repo,
    versions,
    shares,
    runs,
    versionRows,
    versionFailures,
    shareRows,
    suggestionRows,
    addVersion,
    seedRun,
    reset,
  };
}
