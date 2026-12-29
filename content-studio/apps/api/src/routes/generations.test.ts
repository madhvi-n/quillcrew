import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, describe, it } from "node:test";
import type { GenerationRepository } from "@studio/db";
import {
  API_TOKEN_AUDIENCE,
  API_TOKEN_ISSUER,
  API_TOKEN_QUERY_PARAM,
  GENERATION_JOB_NAME,
  STREAM_EVENTS,
  apiPaths,
  type ApiErrorBody,
  type ApiSuccess,
  type GenerationDetail,
  type GenerationFailure,
  type GenerationSummary,
  type ListGenerationsQuery,
  type Page,
} from "@studio/shared";
import type { FastifyInstance, InjectOptions } from "fastify";
import { SignJWT } from "jose";
import { buildApp } from "../app";
import type { ApiConfig } from "../config";
import type { AppDeps } from "../deps";
import { redactTokenInUrl } from "../lib/auth";

const config: ApiConfig = {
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

function detailOf(summary: GenerationSummary): GenerationDetail {
  return {
    ...summary,
    attempts: 0,
    agentModel: null,
    judgeModel: null,
    research: null,
    post: null,
    validation: null,
    judge: null,
    issues: [],
    failure: null,
    startedAt: null,
  };
}

const ALICE = "alice@example.com";
const BOB = "bob@example.com";

/** Mints a token the way the web app does (lib/api-token.ts there). */
function mintToken(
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
    .sign(new TextEncoder().encode(overrides.secret ?? config.auth.secret));
}

/** In-memory users table: one id per email, like the upsert in @studio/db. */
function fakeUsers() {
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

/** In-memory stand-in for the Prisma repository: only what the generation routes call. */
function fakeRepo() {
  const rows = new Map<string, GenerationDetail>();
  const owners = new Map<string, string>();
  const failures: { id: string; failure: GenerationFailure }[] = [];
  const listCalls: ListGenerationsQuery[] = [];
  const repo = {
    async create({ userId, ...input }) {
      const summary: GenerationSummary = {
        id: randomUUID(),
        status: "QUEUED",
        source: "STUDIO",
        currentStep: null,
        ...input,
        hook: null,
        validatorScore: null,
        judgeScore: null,
        createdAt: new Date().toISOString(),
        finishedAt: null,
      };
      rows.set(summary.id, detailOf(summary));
      owners.set(summary.id, userId);
      return summary;
    },
    async findById(id, scope = {}) {
      if (scope.userId && owners.get(id) !== scope.userId) return null;
      return rows.get(id) ?? null;
    },
    async list(userId, query) {
      listCalls.push(query);
      const items = [...rows.values()].filter((row) => owners.get(row.id) === userId).slice(0, query.limit);
      return { items, nextCursor: null };
    },
    async fail(id, failure) {
      failures.push({ id, failure });
      return true;
    },
    async ping() {},
  } satisfies Partial<GenerationRepository>;
  return { repo: repo as unknown as GenerationRepository, rows, owners, failures, listCalls };
}

function fakeQueue() {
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

const prompts: AppDeps["prompts"] = {
  listVersions: async () => ["v1"],
  hasVersion: async (version) => version === "v1",
  listFiles: async () => [],
  readFiles: async () => [],
};

describe("generation routes", () => {
  let app: FastifyInstance;
  let repoState: ReturnType<typeof fakeRepo>;
  let queueState: ReturnType<typeof fakeQueue>;
  let userState: ReturnType<typeof fakeUsers>;
  let alice: string;
  let bob: string;

  before(async () => {
    repoState = fakeRepo();
    queueState = fakeQueue();
    userState = fakeUsers();
    // Routes capture deps at registration, so the fakes are built once and reset between tests.
    app = await buildApp({
      config,
      repo: repoState.repo,
      users: userState.users,
      queue: queueState.queue,
      hub: { subscribe: () => () => {} },
      prompts,
      redis: { ping: async () => "PONG" },
    });
    await app.ready();
    [alice, bob] = await Promise.all([mintToken(ALICE), mintToken(BOB)]);
  });

  after(() => app.close());

  beforeEach(() => {
    repoState.rows.clear();
    repoState.owners.clear();
    repoState.failures.length = 0;
    repoState.listCalls.length = 0;
    queueState.added.length = 0;
    queueState.setDown(false);
  });

  /** A request as the signed-in web app sends it (Alice unless another token is given). */
  const call = (options: InjectOptions & { url: string }, token = alice) =>
    app.inject({ ...options, headers: { ...options.headers, authorization: `Bearer ${token}` } });
  const create = (payload: Record<string, unknown>, token = alice) =>
    call({ method: "POST", url: apiPaths.generations(), payload }, token);

  it("creates a generation, enqueues it and returns 202 with a location", async () => {
    const res = await create({ topic: "  Shipping on Fridays  ", tone: "casual", postType: "story" });

    assert.equal(res.statusCode, 202);
    const { data } = res.json<ApiSuccess<GenerationSummary>>();
    assert.equal(data.status, "QUEUED");
    assert.equal(data.topic, "Shipping on Fridays");
    assert.equal(data.tone, "casual");
    assert.equal(data.postType, "story");
    assert.equal(data.promptVersion, "v1");
    assert.equal(res.headers.location, apiPaths.generation(data.id));
    assert.deepEqual(queueState.added, [
      { name: GENERATION_JOB_NAME, data: { generationId: data.id }, opts: { jobId: data.id } },
    ]);
  });

  it("applies catalog defaults when tone, post type and prompt version are omitted", async () => {
    const res = await create({ topic: "Defaults" });

    assert.equal(res.statusCode, 202);
    const { data } = res.json<ApiSuccess<GenerationSummary>>();
    assert.equal(data.tone, "professional");
    assert.equal(data.postType, "thought-leader");
    assert.equal(data.promptVersion, config.prompts.defaultVersion);
  });

  it("rejects an empty topic with 400 VALIDATION_ERROR and creates nothing", async () => {
    const res = await create({ topic: "   " });

    assert.equal(res.statusCode, 400);
    const { error } = res.json<ApiErrorBody>();
    assert.equal(error.code, "VALIDATION_ERROR");
    assert.ok(error.details?.some((issue) => issue.path === "topic"));
    assert.equal(repoState.rows.size, 0);
    assert.equal(queueState.added.length, 0);
  });

  it("rejects an unknown prompt version with 422 PROMPT_VERSION_NOT_FOUND", async () => {
    const res = await create({ topic: "Topic", promptVersion: "v99" });

    assert.equal(res.statusCode, 422);
    assert.equal(res.json<ApiErrorBody>().error.code, "PROMPT_VERSION_NOT_FOUND");
    assert.equal(repoState.rows.size, 0);
    assert.equal(queueState.added.length, 0);
  });

  it("returns 503 QUEUE_UNAVAILABLE and marks the row failed when enqueueing fails", async () => {
    queueState.setDown(true);
    const res = await create({ topic: "Topic" });

    assert.equal(res.statusCode, 503);
    assert.equal(res.json<ApiErrorBody>().error.code, "QUEUE_UNAVAILABLE");
    assert.equal(repoState.failures.length, 1);
    const [row] = repoState.rows.values();
    assert.equal(repoState.failures[0]?.id, row?.id);
    assert.equal(repoState.failures[0]?.failure.code, "ENQUEUE_FAILED");
  });

  it("lists generations with parsed query defaults", async () => {
    await create({ topic: "First" });
    await create({ topic: "Second" });

    const res = await call({ method: "GET", url: `${apiPaths.generations()}?status=&tone=casual` });

    assert.equal(res.statusCode, 200);
    const { data } = res.json<ApiSuccess<Page<GenerationSummary>>>();
    assert.deepEqual(
      data.items.map((item) => item.topic),
      ["First", "Second"],
    );
    assert.equal(data.nextCursor, null);
    assert.equal(repoState.listCalls[0]?.limit, config.limits.pageSizeDefault);
    assert.equal(repoState.listCalls[0]?.status, undefined);
    assert.equal(repoState.listCalls[0]?.tone, "casual");
  });

  it("rejects an invalid list query with 400", async () => {
    const res = await call({ method: "GET", url: `${apiPaths.generations()}?limit=0` });

    assert.equal(res.statusCode, 400);
    assert.equal(res.json<ApiErrorBody>().error.code, "VALIDATION_ERROR");
  });

  it("gets a generation by id", async () => {
    const created = (await create({ topic: "Fetch me" })).json<ApiSuccess<GenerationSummary>>().data;

    const res = await call({ method: "GET", url: apiPaths.generation(created.id) });

    assert.equal(res.statusCode, 200);
    const { data } = res.json<ApiSuccess<GenerationDetail>>();
    assert.equal(data.id, created.id);
    assert.equal(data.topic, "Fetch me");
    assert.deepEqual(data.issues, []);
  });

  it("returns 404 NOT_FOUND for an unknown generation", async () => {
    const res = await call({ method: "GET", url: apiPaths.generation(randomUUID()) });

    assert.equal(res.statusCode, 404);
    assert.equal(res.json<ApiErrorBody>().error.code, "NOT_FOUND");
  });

  it("returns 400 for a malformed generation id", async () => {
    const res = await call({ method: "GET", url: apiPaths.generation("not-a-uuid") });

    assert.equal(res.statusCode, 400);
    assert.equal(res.json<ApiErrorBody>().error.code, "VALIDATION_ERROR");
  });
  describe("authentication", () => {
    it("rejects /v1 requests without a token with 401 UNAUTHENTICATED", async () => {
      for (const url of [
        apiPaths.generations(),
        apiPaths.catalog(),
        apiPaths.insights(),
        apiPaths.prompts(),
      ]) {
        const res = await app.inject({ method: "GET", url });
        assert.equal(res.statusCode, 401, url);
        assert.equal(res.json<ApiErrorBody>().error.code, "UNAUTHENTICATED");
      }
      const post = await app.inject({ method: "POST", url: apiPaths.generations(), payload: { topic: "x" } });
      assert.equal(post.statusCode, 401);
      assert.equal(repoState.rows.size, 0);
      assert.equal(queueState.added.length, 0);
    });

    it("rejects a token signed with another secret, for another audience, expired or malformed", async () => {
      const tokens = await Promise.all([
        mintToken(ALICE, { secret: "some-other-secret-that-is-also-32-characters" }),
        mintToken(ALICE, { audience: "someone-else" }),
        mintToken(ALICE, { expiresIn: Math.floor(Date.now() / 1000) - 60 }),
      ]);
      for (const token of [...tokens, "not-a-jwt"]) {
        const res = await call({ method: "GET", url: apiPaths.generations() }, token);
        assert.equal(res.statusCode, 401);
        assert.equal(res.json<ApiErrorBody>().error.code, "UNAUTHENTICATED");
      }
      const basic = await app.inject({
        method: "GET",
        url: apiPaths.generations(),
        headers: { authorization: "Basic YWxpY2U6cGFzcw==" },
      });
      assert.equal(basic.statusCode, 401);
    });

    it("keeps /health public", async () => {
      const res = await app.inject({ method: "GET", url: "/health" });
      assert.equal(res.statusCode, 200);
    });

    it("creates the user row once per email, not once per request", async () => {
      await call({ method: "GET", url: apiPaths.generations() });
      await call({ method: "GET", url: apiPaths.generations() });
      assert.equal(userState.upserts.filter((email) => email === ALICE).length, 1);
    });

    it("redacts the query-string token from logged URLs", () => {
      assert.equal(
        redactTokenInUrl(`/v1/generations/x/events?a=1&${API_TOKEN_QUERY_PARAM}=secret.jwt.value&b=2`),
        `/v1/generations/x/events?a=1&${API_TOKEN_QUERY_PARAM}=[REDACTED]&b=2`,
      );
    });

    it("only accepts a query-string token on the live-updates route", async () => {
      const res = await app.inject({
        method: "GET",
        url: `${apiPaths.generations()}?${API_TOKEN_QUERY_PARAM}=${alice}`,
      });
      assert.equal(res.statusCode, 401);
    });
  });

  describe("per-user isolation", () => {
    it("assigns a new generation to the caller", async () => {
      const { data } = (await create({ topic: "Mine" })).json<ApiSuccess<GenerationSummary>>();
      assert.equal(repoState.owners.get(data.id), userState.ids.get(ALICE));
    });

    it("returns 404, not 403, for another user's generation", async () => {
      const { data } = (await create({ topic: "Alice only" })).json<ApiSuccess<GenerationSummary>>();

      const res = await call({ method: "GET", url: apiPaths.generation(data.id) }, bob);

      assert.equal(res.statusCode, 404);
      assert.equal(res.json<ApiErrorBody>().error.code, "NOT_FOUND");
    });

    it("lists only the caller's generations", async () => {
      await create({ topic: "Alice 1" });
      await create({ topic: "Bob 1" }, bob);
      await create({ topic: "Alice 2" });

      const mine = await call({ method: "GET", url: apiPaths.generations() });
      const theirs = await call({ method: "GET", url: apiPaths.generations() }, bob);

      const topics = (res: typeof mine) =>
        res.json<ApiSuccess<Page<GenerationSummary>>>().data.items.map((item) => item.topic);
      assert.deepEqual(topics(mine), ["Alice 1", "Alice 2"]);
      assert.deepEqual(topics(theirs), ["Bob 1"]);
    });

    it("streams events with the token in the query string, and 404s for another user's run", async () => {
      const { data } = (await create({ topic: "Streamed" })).json<ApiSuccess<GenerationSummary>>();
      const row = repoState.rows.get(data.id);
      assert.ok(row);
      repoState.rows.set(data.id, { ...row, status: "SUCCEEDED" }); // Finished: the stream ends at once.
      const eventsUrl = (token: string) =>
        `${apiPaths.generationEvents(data.id)}?${API_TOKEN_QUERY_PARAM}=${token}`;

      const res = await app.inject({ method: "GET", url: eventsUrl(alice) });
      assert.equal(res.statusCode, 200);
      assert.match(String(res.headers["content-type"]), /text\/event-stream/);
      assert.match(res.body, new RegExp(`event: ${STREAM_EVENTS.snapshot}`));
      assert.match(res.body, new RegExp(`event: ${STREAM_EVENTS.end}`));

      const other = await app.inject({ method: "GET", url: eventsUrl(bob) });
      assert.equal(other.statusCode, 404);

      const anonymous = await app.inject({ method: "GET", url: apiPaths.generationEvents(data.id) });
      assert.equal(anonymous.statusCode, 401);
    });
  });

  describe("starting a failed run again", () => {
    const retry = (id: string, token = alice) =>
      call({ method: "POST", url: apiPaths.retryGeneration(id) }, token);
    /** Creates a run as Alice and sets its status, as the worker would. */
    const runWithStatus = async (status: GenerationSummary["status"], topic = "Retry me") => {
      const { data } = (await create({ topic, tone: "casual", postType: "story", promptVersion: "v1" })).json<
        ApiSuccess<GenerationSummary>
      >();
      const row = repoState.rows.get(data.id);
      assert.ok(row);
      repoState.rows.set(data.id, { ...row, status });
      queueState.added.length = 0;
      return data;
    };

    it("starts a new run with the same inputs and queues it", async () => {
      const failed = await runWithStatus("FAILED");

      const res = await retry(failed.id);

      assert.equal(res.statusCode, 202);
      const { data } = res.json<ApiSuccess<GenerationSummary>>();
      assert.notEqual(data.id, failed.id);
      assert.equal(data.status, "QUEUED");
      assert.deepEqual(
        [data.topic, data.tone, data.postType, data.promptVersion],
        [failed.topic, failed.tone, failed.postType, failed.promptVersion],
      );
      assert.equal(res.headers.location, apiPaths.generation(data.id));
      assert.deepEqual(queueState.added, [
        { name: GENERATION_JOB_NAME, data: { generationId: data.id }, opts: { jobId: data.id } },
      ]);
      assert.equal(repoState.rows.get(failed.id)?.status, "FAILED", "the failed run stays in the history");
    });

    it("refuses runs that did not fail with 409 NOT_RETRYABLE", async () => {
      for (const status of ["SUCCEEDED", "RUNNING", "QUEUED"] as const) {
        const run = await runWithStatus(status, `Not failed: ${status}`);
        const res = await retry(run.id);
        assert.equal(res.statusCode, 409, status);
        assert.equal(res.json<ApiErrorBody>().error.code, "NOT_RETRYABLE");
      }
      assert.equal(queueState.added.length, 0);
    });

    it("returns 404 for another user's failed run and 401 without a token", async () => {
      const failed = await runWithStatus("FAILED");

      const asBob = await retry(failed.id, bob);
      assert.equal(asBob.statusCode, 404);
      assert.equal(asBob.json<ApiErrorBody>().error.code, "NOT_FOUND");
      const anonymous = await app.inject({ method: "POST", url: apiPaths.retryGeneration(failed.id) });
      assert.equal(anonymous.statusCode, 401);
      assert.equal(queueState.added.length, 0);
    });

    it("rejects a stored tone that is no longer offered with 400 VALIDATION_ERROR", async () => {
      const failed = await runWithStatus("FAILED");
      const row = repoState.rows.get(failed.id);
      assert.ok(row);
      repoState.rows.set(failed.id, { ...row, tone: "sarcastic" });

      const res = await retry(failed.id);

      assert.equal(res.statusCode, 400);
      assert.equal(res.json<ApiErrorBody>().error.code, "VALIDATION_ERROR");
      assert.equal(queueState.added.length, 0);
    });
  });
});
