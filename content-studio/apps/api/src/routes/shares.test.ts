import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, beforeEach, describe, it } from "node:test";
import {
  POST_LIMITS,
  apiPaths,
  type ApiErrorBody,
  type ApiSuccess,
  type CreatedPostShare,
  type PostShare,
  type PostSuggestion,
  type SharedPost,
} from "@studio/shared";
import type { FastifyInstance, InjectOptions } from "fastify";
import { buildApp } from "../app";
import { fakeQueue, fakeStore, fakeUsers, mintToken, testConfig, testPrompts } from "../test-support";
import { PUBLIC_SUGGESTION_RATE_LIMIT } from "./shares";

const ALICE = "alice@example.com";
const BOB = "bob@example.com";

let ipCounter = 0;
/** Public routes are limited per IP, so each test posts from its own address. */
const nextIp = () => `10.0.0.${++ipCounter}`;

describe("share links and suggestions", () => {
  let app: FastifyInstance;
  const store = fakeStore();
  const userState = fakeUsers();
  let alice: string;
  let bob: string;
  let aliceId: string;

  before(async () => {
    app = await buildApp({
      config: testConfig,
      repo: store.repo,
      users: userState.users,
      versions: store.versions,
      shares: store.shares,
      queue: fakeQueue().queue,
      hub: { subscribe: () => () => {} },
      prompts: testPrompts,
      redis: { ping: async () => "PONG" },
    });
    await app.ready();
    [alice, bob] = await Promise.all([mintToken(ALICE), mintToken(BOB)]);
    aliceId = (await userState.users.upsertByEmail({ email: ALICE })).id;
  });

  after(() => app.close());

  beforeEach(() => store.reset());

  const call = (options: InjectOptions & { url: string }, token = alice) =>
    app.inject({ ...options, headers: { ...options.headers, authorization: `Bearer ${token}` } });
  const createShare = async (runId: string, token = alice) =>
    call({ method: "POST", url: apiPaths.shares(runId) }, token);
  const shareOf = async (runId: string) => {
    const res = await createShare(runId);
    assert.equal(res.statusCode, 201);
    return res.json<ApiSuccess<CreatedPostShare>>().data;
  };
  /** Anonymous, like a visitor's browser. */
  const viewShared = (token: string) => app.inject({ method: "GET", url: apiPaths.sharedPost(token) });
  const suggest = (token: string, payload: Record<string, unknown>, remoteAddress = nextIp()) =>
    app.inject({ method: "POST", url: apiPaths.sharedSuggestions(token), payload, remoteAddress });

  describe("owner routes", () => {
    it("creates a link and returns the token once; only its SHA-256 is stored", async () => {
      const run = store.seedRun(aliceId);

      const share = await shareOf(run.id);

      assert.match(share.token, /^[A-Za-z0-9_-]{43}$/);
      assert.equal(share.revokedAt, null);
      const [row] = store.shareRows;
      assert.equal(row?.tokenHash, createHash("sha256").update(share.token).digest("hex"));
      assert.equal(row?.userId, aliceId);
      assert.ok(!JSON.stringify(store.shareRows).includes(share.token));

      const listed = await call({ method: "GET", url: apiPaths.shares(run.id) });
      assert.deepEqual(
        listed.json<ApiSuccess<PostShare[]>>().data.map((entry) => entry.id),
        [share.id],
      );
      assert.ok(!listed.body.includes(share.token), "the token is never listed");
    });

    it("revokes the previous link when a new one is created", async () => {
      const run = store.seedRun(aliceId);
      const first = await shareOf(run.id);
      const second = await shareOf(run.id);

      assert.equal((await viewShared(first.token)).statusCode, 404);
      assert.equal((await viewShared(second.token)).statusCode, 200);
    });

    it("revokes a link, after which it stops working", async () => {
      const run = store.seedRun(aliceId);
      const share = await shareOf(run.id);

      const res = await call({ method: "DELETE", url: apiPaths.share(run.id, share.id) });

      assert.equal(res.statusCode, 200);
      assert.ok(res.json<ApiSuccess<PostShare>>().data.revokedAt);
      assert.equal((await viewShared(share.token)).statusCode, 404);
      assert.equal((await suggest(share.token, { body: "Nice" })).statusCode, 404);
      const unknown = await call({ method: "DELETE", url: apiPaths.share(run.id, randomUUID()) });
      assert.equal(unknown.statusCode, 404);
    });

    it("only shares successful runs (409 NOT_EDITABLE)", async () => {
      const run = store.seedRun(aliceId, "FAILED");
      const res = await createShare(run.id);
      assert.equal(res.statusCode, 409);
      assert.equal(res.json<ApiErrorBody>().error.code, "NOT_EDITABLE");
      assert.equal(store.shareRows.length, 0);
    });

    it("returns 404 on another user's run and 401 without a token", async () => {
      const run = store.seedRun(aliceId);
      const share = await shareOf(run.id);
      const requests: Array<InjectOptions & { url: string }> = [
        { method: "POST", url: apiPaths.shares(run.id) },
        { method: "GET", url: apiPaths.shares(run.id) },
        { method: "DELETE", url: apiPaths.share(run.id, share.id) },
        { method: "GET", url: apiPaths.suggestions(run.id) },
        { method: "PATCH", url: apiPaths.suggestion(run.id, randomUUID()), payload: { resolved: true } },
      ];
      for (const request of requests) {
        const asBob = await call(request, bob);
        assert.equal(asBob.statusCode, 404, `${request.method} ${request.url}`);
        const anonymous = await app.inject(request);
        assert.equal(anonymous.statusCode, 401, `${request.method} ${request.url}`);
        assert.equal(anonymous.json<ApiErrorBody>().error.code, "UNAUTHENTICATED");
      }
      assert.equal(store.shareRows[0]?.revokedAt, null);
    });

    it("lists suggestions with the version they were about, and resolves and reopens them", async () => {
      const run = store.seedRun(aliceId);
      const share = await shareOf(run.id);
      assert.equal(
        (await suggest(share.token, { authorName: "Sam", body: "Cut the last line" })).statusCode,
        201,
      );

      const listed = await call({ method: "GET", url: apiPaths.suggestions(run.id) });
      const [suggestion] = listed.json<ApiSuccess<PostSuggestion[]>>().data;
      assert.ok(suggestion);
      assert.equal(suggestion.authorName, "Sam");
      assert.equal(suggestion.body, "Cut the last line");
      assert.equal(suggestion.versionNumber, 1);
      assert.equal(suggestion.resolvedAt, null);

      const patch = (payload: unknown) =>
        call({
          method: "PATCH",
          url: apiPaths.suggestion(run.id, suggestion.id),
          payload: payload as object,
        });
      const resolved = await patch({ resolved: true });
      assert.equal(resolved.statusCode, 200);
      assert.ok(resolved.json<ApiSuccess<PostSuggestion>>().data.resolvedAt);
      const reopened = await patch({ resolved: false });
      assert.equal(reopened.json<ApiSuccess<PostSuggestion>>().data.resolvedAt, null);
      assert.equal((await patch({ resolved: "yes" })).statusCode, 400);
      const unknown = await call({
        method: "PATCH",
        url: apiPaths.suggestion(run.id, randomUUID()),
        payload: { resolved: true },
      });
      assert.equal(unknown.statusCode, 404);
    });
  });

  describe("public routes (no sign-in)", () => {
    it("shows the latest successful version without a token and leaks nothing about the owner", async () => {
      const run = store.seedRun(aliceId);
      store.addVersion(run.id, { source: "EDITED", status: "SUCCEEDED", content: "Version two" });
      store.addVersion(run.id, { source: "IMPROVED", status: "RUNNING" });
      const share = await shareOf(run.id);

      const res = await viewShared(share.token);

      assert.equal(res.statusCode, 200);
      assert.equal(res.headers["cache-control"], "no-store");
      assert.match(String(res.headers["x-robots-tag"]), /noindex/);
      const { data } = res.json<ApiSuccess<SharedPost>>();
      assert.deepEqual(data, {
        topic: run.topic,
        tone: run.tone,
        postType: run.postType,
        version: { number: 2, content: "Version two" },
      });
      for (const secret of [ALICE, aliceId, run.id, share.id, "validatorScore", "judgeScore", "research"]) {
        assert.ok(!res.body.includes(secret), `the response must not include ${secret}`);
      }
    });

    it("answers 404 NOT_FOUND for unknown, malformed or revoked tokens", async () => {
      for (const token of ["A".repeat(43), "short", "has.dots.in.it.and.is.long.enough.to.be.a.token.yes"]) {
        const res = await viewShared(token);
        assert.equal(res.statusCode, 404, token);
        assert.equal(res.json<ApiErrorBody>().error.code, "NOT_FOUND");
        assert.equal((await suggest(token, { body: "Hello" })).statusCode, 404);
      }
    });

    it("stops working when the run is no longer successful", async () => {
      const run = store.seedRun(aliceId);
      const share = await shareOf(run.id);
      store.runs.set(run.id, { ...run, status: "FAILED" });
      assert.equal((await viewShared(share.token)).statusCode, 404);
    });

    it("accepts a suggestion without a token, on the version that was shown", async () => {
      const run = store.seedRun(aliceId);
      const share = await shareOf(run.id);

      const res = await suggest(share.token, { authorName: "   ", body: "  Lead with the number  " });

      assert.equal(res.statusCode, 201);
      assert.deepEqual(Object.keys(res.json<ApiSuccess<object>>().data), ["createdAt"]);
      const [row] = store.suggestionRows;
      assert.equal(row?.authorName, null, "a blank name is anonymous");
      assert.equal(row?.body, "Lead with the number");
      assert.equal(row?.generationId, run.id);
      assert.equal(row?.versionId, store.versionRows[0]?.id);
    });

    it("validates the suggestion", async () => {
      const run = store.seedRun(aliceId);
      const share = await shareOf(run.id);
      const ip = nextIp();
      for (const payload of [
        { body: "  " },
        { body: "x".repeat(POST_LIMITS.suggestionMaxLength + 1) },
        { body: "ok", authorName: "n".repeat(POST_LIMITS.authorNameMaxLength + 1) },
      ]) {
        const res = await suggest(share.token, payload, ip);
        assert.equal(res.statusCode, 400);
        assert.equal(res.json<ApiErrorBody>().error.code, "VALIDATION_ERROR");
      }
      assert.equal(store.suggestionRows.length, 0);
    });

    it(`limits suggestions to ${PUBLIC_SUGGESTION_RATE_LIMIT.max} a minute per IP`, async () => {
      const run = store.seedRun(aliceId);
      const share = await shareOf(run.id);
      const ip = nextIp();
      for (let i = 0; i < PUBLIC_SUGGESTION_RATE_LIMIT.max; i += 1) {
        assert.equal((await suggest(share.token, { body: `Idea ${i}` }, ip)).statusCode, 201);
      }
      const limited = await suggest(share.token, { body: "One more" }, ip);
      assert.equal(limited.statusCode, 429);
      assert.equal(limited.json<ApiErrorBody>().error.code, "RATE_LIMITED");
      assert.equal((await suggest(share.token, { body: "Someone else" })).statusCode, 201);
    });

    it("keeps the request body limit", async () => {
      const run = store.seedRun(aliceId);
      const share = await shareOf(run.id);
      const res = await suggest(share.token, { body: "x".repeat(testConfig.server.bodyLimit + 1) });
      assert.equal(res.statusCode, 413);
    });
  });
});
