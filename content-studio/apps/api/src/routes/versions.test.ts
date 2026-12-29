import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, describe, it } from "node:test";
import {
  IMPROVE_VERSION_JOB_NAME,
  POST_LIMITS,
  apiPaths,
  type ApiErrorBody,
  type ApiSuccess,
  type PostVersion,
} from "@studio/shared";
import type { FastifyInstance, InjectOptions } from "fastify";
import { buildApp } from "../app";
import { fakeQueue, fakeStore, fakeUsers, mintToken, testConfig, testPrompts } from "../test-support";

const ALICE = "alice@example.com";
const BOB = "bob@example.com";

describe("post version routes", () => {
  let app: FastifyInstance;
  const store = fakeStore();
  const queueState = fakeQueue();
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
      queue: queueState.queue,
      hub: { subscribe: () => () => {} },
      prompts: testPrompts,
      redis: { ping: async () => "PONG" },
    });
    await app.ready();
    [alice, bob] = await Promise.all([mintToken(ALICE), mintToken(BOB)]);
    aliceId = (await userState.users.upsertByEmail({ email: ALICE })).id;
  });

  after(() => app.close());

  beforeEach(() => {
    store.reset();
    queueState.added.length = 0;
    queueState.setDown(false);
  });

  const call = (options: InjectOptions & { url: string }, token = alice) =>
    app.inject({ ...options, headers: { ...options.headers, authorization: `Bearer ${token}` } });
  const list = (id: string, token = alice) => call({ method: "GET", url: apiPaths.versions(id) }, token);
  const edit = (id: string, payload: Record<string, unknown>, token = alice) =>
    call({ method: "POST", url: apiPaths.versions(id), payload }, token);
  const improve = (id: string, versionId: string, payload: Record<string, unknown>, token = alice) =>
    call({ method: "POST", url: apiPaths.improveVersion(id, versionId), payload }, token);
  const firstVersion = (runId: string) => {
    const version = store.versionRows.find((v) => v.generationId === runId && v.number === 1);
    assert.ok(version);
    return version;
  };

  describe("listing", () => {
    it("lists a run's versions, newest first", async () => {
      const run = store.seedRun(aliceId);
      await edit(run.id, { content: "Edited once" });

      const res = await list(run.id);

      assert.equal(res.statusCode, 200);
      const { data } = res.json<ApiSuccess<PostVersion[]>>();
      assert.deepEqual(
        data.map((v) => [v.number, v.source]),
        [
          [2, "EDITED"],
          [1, "GENERATED"],
        ],
      );
    });

    it("returns 404 for another user's run and 401 without a token", async () => {
      const run = store.seedRun(aliceId);

      const asBob = await list(run.id, bob);
      assert.equal(asBob.statusCode, 404);
      assert.equal(asBob.json<ApiErrorBody>().error.code, "NOT_FOUND");
      const anonymous = await app.inject({ method: "GET", url: apiPaths.versions(run.id) });
      assert.equal(anonymous.statusCode, 401);
      assert.equal(anonymous.json<ApiErrorBody>().error.code, "UNAUTHENTICATED");
    });
  });

  describe("editing", () => {
    it("saves an edit as a new succeeded EDITED version", async () => {
      const run = store.seedRun(aliceId);
      const base = firstVersion(run.id);

      const res = await edit(run.id, { content: "  A better post  ", basedOnVersionId: base.id });

      assert.equal(res.statusCode, 201);
      const { data } = res.json<ApiSuccess<PostVersion>>();
      assert.equal(data.number, 2);
      assert.equal(data.source, "EDITED");
      assert.equal(data.status, "SUCCEEDED");
      assert.equal(data.content, "A better post");
      assert.equal(data.basedOnVersionId, base.id);
      assert.equal(base.content, "Hook\n\nBody.", "earlier versions never change");
      assert.equal(queueState.added.length, 0, "an edit costs no model calls");
    });

    it("rejects empty or too-long content with 400 VALIDATION_ERROR", async () => {
      const run = store.seedRun(aliceId);
      for (const content of ["   ", "x".repeat(POST_LIMITS.postMaxLength + 1)]) {
        const res = await edit(run.id, { content });
        assert.equal(res.statusCode, 400);
        const { error } = res.json<ApiErrorBody>();
        assert.equal(error.code, "VALIDATION_ERROR");
        assert.ok(error.details?.some((issue) => issue.path === "content"));
      }
      const atLimit = await edit(run.id, { content: "x".repeat(POST_LIMITS.postMaxLength) });
      assert.equal(atLimit.statusCode, 201);
    });

    it("refuses runs that did not succeed with 409 NOT_EDITABLE", async () => {
      for (const status of ["FAILED", "RUNNING", "QUEUED"] as const) {
        const run = store.seedRun(aliceId, status);
        const res = await edit(run.id, { content: "Text" });
        assert.equal(res.statusCode, 409, status);
        assert.equal(res.json<ApiErrorBody>().error.code, "NOT_EDITABLE");
      }
    });

    it("returns 404 for another user's run and for a base version from another run", async () => {
      const run = store.seedRun(aliceId);
      const other = store.seedRun(aliceId);

      assert.equal((await edit(run.id, { content: "Text" }, bob)).statusCode, 404);
      const foreignBase = await edit(run.id, {
        content: "Text",
        basedOnVersionId: firstVersion(other.id).id,
      });
      assert.equal(foreignBase.statusCode, 404);
      assert.equal(store.versionRows.filter((v) => v.generationId === run.id).length, 1);
    });
  });

  describe("improving", () => {
    it("creates a QUEUED IMPROVED version, enqueues it with jobId = version id and returns 202", async () => {
      const run = store.seedRun(aliceId);
      const base = firstVersion(run.id);

      const res = await improve(run.id, base.id, { feedback: "  Shorter, please  " });

      assert.equal(res.statusCode, 202);
      const { data } = res.json<ApiSuccess<PostVersion>>();
      assert.equal(data.source, "IMPROVED");
      assert.equal(data.status, "QUEUED");
      assert.equal(data.feedback, "Shorter, please");
      assert.equal(data.basedOnVersionId, base.id);
      assert.equal(data.content, null);
      assert.equal(res.headers.location, apiPaths.versions(run.id));
      assert.deepEqual(queueState.added, [
        { name: IMPROVE_VERSION_JOB_NAME, data: { versionId: data.id }, opts: { jobId: data.id } },
      ]);
    });

    it("validates the feedback (1 to 1000 characters)", async () => {
      const run = store.seedRun(aliceId);
      const base = firstVersion(run.id);
      for (const feedback of ["  ", "x".repeat(POST_LIMITS.feedbackMaxLength + 1)]) {
        const res = await improve(run.id, base.id, { feedback });
        assert.equal(res.statusCode, 400);
        assert.equal(res.json<ApiErrorBody>().error.code, "VALIDATION_ERROR");
      }
      assert.equal((await improve(run.id, base.id, {})).statusCode, 400);
      assert.equal(queueState.added.length, 0);
    });

    it("refuses a run that did not succeed, or a base version that is still pending, with 409", async () => {
      const failed = store.seedRun(aliceId, "FAILED");
      const failedRes = await improve(failed.id, randomUUID(), { feedback: "More data" });
      assert.equal(failedRes.statusCode, 409);
      assert.equal(failedRes.json<ApiErrorBody>().error.code, "NOT_EDITABLE");

      const run = store.seedRun(aliceId);
      const pending = store.addVersion(run.id, { source: "IMPROVED", status: "RUNNING" });
      const pendingRes = await improve(run.id, pending.id, { feedback: "More data" });
      assert.equal(pendingRes.statusCode, 409);
      assert.equal(pendingRes.json<ApiErrorBody>().error.code, "NOT_EDITABLE");
      assert.equal(queueState.added.length, 0);
    });

    it("returns 404 for another user's run, an unknown version, and 401 without a token", async () => {
      const run = store.seedRun(aliceId);
      const base = firstVersion(run.id);

      assert.equal((await improve(run.id, base.id, { feedback: "x" }, bob)).statusCode, 404);
      assert.equal((await improve(run.id, randomUUID(), { feedback: "x" })).statusCode, 404);
      const anonymous = await app.inject({
        method: "POST",
        url: apiPaths.improveVersion(run.id, base.id),
        payload: { feedback: "x" },
      });
      assert.equal(anonymous.statusCode, 401);
      assert.equal(queueState.added.length, 0);
    });

    it("returns 503 QUEUE_UNAVAILABLE and marks the new version failed when enqueueing fails", async () => {
      const run = store.seedRun(aliceId);
      queueState.setDown(true);

      const res = await improve(run.id, firstVersion(run.id).id, { feedback: "Punchier hook" });

      assert.equal(res.statusCode, 503);
      assert.equal(res.json<ApiErrorBody>().error.code, "QUEUE_UNAVAILABLE");
      const improved = store.versionRows.find((v) => v.source === "IMPROVED");
      assert.ok(improved);
      assert.equal(improved.status, "FAILED");
      assert.deepEqual(
        store.versionFailures.map((entry) => [entry.id, entry.failure.code]),
        [[improved.id, "ENQUEUE_FAILED"]],
      );
    });
  });
});
