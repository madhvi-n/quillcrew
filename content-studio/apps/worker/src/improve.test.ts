import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ImproveInput, ImprovedResult } from "@studio/db";
import type { RevisionInput, RevisionResult } from "@studio/pipeline";
import type {
  GenerationStatus,
  ImproveVersionJobData,
  PipelineIssue,
  PostVersionFailure,
} from "@studio/shared";
import type { Job } from "bullmq";
import { pino } from "pino";
import { createImproveProcessor, type ImproveProcessorDeps } from "./improve";

const POST = { content: "New hook\n\nShorter body.", hook: "New hook", wordCount: 4, factsUsed: [] };
const VALIDATION = {
  passed: true,
  score: 8,
  accuracyIssues: [],
  qualityIssues: [],
  cringeFlags: [],
  suggestions: [],
  verdict: "good",
};
const JUDGE = {
  model: "j",
  scores: { hook: 8, authenticity: 8, clarity: 8, engagement: 8, toneMatch: 8 },
  overall: 8,
  strengths: [],
  weaknesses: [],
  deductions: [],
  verdict: "ok",
};

function fakeJob(attemptsMade = 0, attempts = 1) {
  return {
    id: "version-1",
    name: "improve-version",
    data: { versionId: "version-1" },
    attemptsMade,
    opts: { attempts },
  } as unknown as Job<ImproveVersionJobData>;
}

/** An in-memory post_versions row and the calls the processor made on it. */
function fakeVersions(overrides: Partial<ImproveInput> = {}) {
  const row: {
    status: GenerationStatus;
    models?: { agentModel: string; judgeModel: string | null };
    result?: ImprovedResult;
    failure?: PostVersionFailure;
    issues?: PipelineIssue[];
  } = { status: overrides.status ?? "QUEUED" };
  const versions: ImproveProcessorDeps["versions"] = {
    findImproveInput: async (id) => ({
      id,
      status: row.status,
      feedback: "Make it shorter",
      baseContent: "Old hook\n\nA long body.",
      run: {
        id: "gen-1",
        userId: "user-1",
        topic: "t",
        tone: "casual",
        postType: "story",
        promptVersion: "v2",
        research: { queries: [], sources: [], insights: null },
      },
      ...overrides,
    }),
    markRunning: async (_id, models) => {
      row.status = "RUNNING";
      row.models = models;
    },
    complete: async (_id, result) => {
      row.status = "SUCCEEDED";
      row.result = result;
    },
    fail: async (_id, failure, issues) => {
      row.status = "FAILED";
      row.failure = failure;
      row.issues = issues;
      return true;
    },
  };
  return { versions, row };
}

function revising(revise: (input: RevisionInput) => Promise<RevisionResult>) {
  const inputs: RevisionInput[] = [];
  return {
    inputs,
    pipeline: { revise: (input: RevisionInput) => (inputs.push(input), revise(input)) },
  };
}

const deps = (
  versions: ImproveProcessorDeps["versions"],
  pipeline: ImproveProcessorDeps["pipeline"],
): ImproveProcessorDeps => ({
  versions,
  pipeline,
  models: { agent: "a", judge: "j" },
  logger: pino({ level: "silent" }),
});

describe("improve-version processor", () => {
  it("revises the base version with the run's settings and stores the scored result", async () => {
    const { versions, row } = fakeVersions();
    const { pipeline, inputs } = revising(async () => ({
      post: POST,
      validation: VALIDATION,
      judge: JUDGE,
      issues: [],
    }));

    await createImproveProcessor(deps(versions, pipeline))(fakeJob());

    assert.deepEqual(inputs, [
      {
        topic: "t",
        tone: "casual",
        postType: "story",
        promptVersion: "v2",
        currentPost: "Old hook\n\nA long body.",
        feedback: "Make it shorter",
        research: { queries: [], sources: [], insights: null },
      },
    ]);
    assert.equal(row.status, "SUCCEEDED");
    assert.deepEqual(row.models, { agentModel: "a", judgeModel: "j" });
    assert.deepEqual(row.result, { post: POST, validation: VALIDATION, judge: JUDGE, issues: [] });
  });

  it("marks the version FAILED with WRITER_FAILED when the writer returned nothing usable", async () => {
    const { versions, row } = fakeVersions();
    const issues: PipelineIssue[] = [{ step: "write", code: "WRITER_FAILED", detail: "bad json" }];
    const { pipeline } = revising(async () => ({ post: null, validation: null, judge: null, issues }));

    await assert.rejects(createImproveProcessor(deps(versions, pipeline))(fakeJob()));

    assert.equal(row.status, "FAILED");
    assert.deepEqual(row.failure, { code: "WRITER_FAILED", detail: "bad json" });
    assert.deepEqual(row.issues, issues);
    assert.equal(row.result, undefined);
  });

  it("records unexpected errors as PIPELINE_ERROR, but leaves the version open when BullMQ will retry", async () => {
    const boom = revising(async () => {
      throw new Error("model timeout");
    }).pipeline;

    const final = fakeVersions();
    await assert.rejects(createImproveProcessor(deps(final.versions, boom))(fakeJob()), /model timeout/);
    assert.deepEqual(final.row.failure, { code: "PIPELINE_ERROR", detail: "model timeout" });

    const retried = fakeVersions();
    await assert.rejects(createImproveProcessor(deps(retried.versions, boom))(fakeJob(0, 3)));
    assert.equal(retried.row.status, "RUNNING");
    assert.equal(retried.row.failure, undefined);
  });

  it("skips a duplicate job for a version that already finished", async () => {
    const { versions, row } = fakeVersions({ status: "SUCCEEDED" });
    const { pipeline, inputs } = revising(async () => assert.fail("must not run"));

    await createImproveProcessor(deps(versions, pipeline))(fakeJob());

    assert.equal(inputs.length, 0);
    assert.equal(row.status, "SUCCEEDED");
  });

  it("fails without calling a model when the base version has no text", async () => {
    const { versions, row } = fakeVersions({ baseContent: null });
    const { pipeline, inputs } = revising(async () => assert.fail("must not run"));

    await assert.rejects(createImproveProcessor(deps(versions, pipeline))(fakeJob(0, 3)));

    assert.equal(inputs.length, 0);
    assert.equal(row.status, "FAILED", "unrecoverable, so it fails on the first attempt");
  });
});
