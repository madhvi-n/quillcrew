import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { PIPELINE_STEPS, type ResearchData, type StepEvent } from "@studio/shared";
import { PipelineStepError } from "../errors";
import { createPipeline, type LlmRole, type PipelineDeps } from "../graph";
import type { ChatClient, ChatRequest } from "../llm";
import type { CompletedRun, MemoryStore } from "../memory";
import type { PromptBundle } from "../prompts/store";
import type { Researcher } from "../research";

const bundle: PromptBundle = {
  version: "test",
  agents: {
    research: { role: "R", goal: "g", backstory: "b" },
    writer: { role: "W", goal: "g", backstory: "b" },
    validator: { role: "V", goal: "g", backstory: "b" },
  },
  tasks: {
    research: "research $topic $post_type $research_data",
    writing: "write $topic $tone $post_type $research_insights $memory_context",
    validation: "validate $post_content $research_insights $tone",
    revision: "revise $topic $tone $post_type $current_post $feedback $research_insights",
  },
  judge: "judge $post_content $topic $tone $post_type",
  pipeline: {
    researchQueries: ["$topic statistics", "$topic news"],
    agentSystemPrompt: "Role: $role",
    memoryContext: { empty: "none", header: "H", entry: "E $index", notAvailable: "N/A" },
  },
};

const REPLIES = {
  research:
    '```json\n{"key_facts":["fact"],"trending_angles":[],"credible_sources":[],"hook_opportunities":[]}\n```',
  writer: '{"post_content":"Hook line\\n\\nBody text here.","hook":"Hook line","facts_used":["fact"]}',
  validator: 'Sure! {"validation_passed": true, "score": "9/10", "suggestions": ["tighten"]}',
  judge:
    '{"hook_score": 8, "authenticity_score": 7, "clarity_score": 9, "engagement_score": 8, "tone_match_score": 9, "overall_score": 8.2, "verdict": "minor-edits"}',
};

class FakeMemory implements MemoryStore {
  saved: CompletedRun[] = [];
  lookups: Parameters<MemoryStore["findRelevant"]>[] = [];
  async findRelevant(...args: Parameters<MemoryStore["findRelevant"]>) {
    this.lookups.push(args);
    return [];
  }
  async save(run: CompletedRun) {
    this.saved.push(run);
  }
}

function role(client: ChatClient): LlmRole {
  return { client, model: "fake-model", temperature: 0, maxTokens: 100 };
}

function agentReplying(writerReply: string): ChatClient {
  const bySystem: Record<string, string> = {
    "Role: R": REPLIES.research,
    "Role: W": writerReply,
    "Role: V": REPLIES.validator,
  };
  return { complete: async ({ system }) => bySystem[system ?? ""] ?? "" };
}

const researcher: Researcher = {
  async searchAll(queries) {
    return queries.map((query, index) =>
      index === 0
        ? { query, sources: [{ title: "T", url: "https://example.com", content: "c" }], error: null }
        : { query, sources: [], error: "timeout" },
    );
  },
};

async function collect(deps: PipelineDeps): Promise<StepEvent[]> {
  const events: StepEvent[] = [];
  const input = {
    runId: "run-1",
    userId: "user-1",
    topic: "ai",
    tone: "casual",
    postType: "story",
    promptVersion: "test",
  };
  for await (const event of createPipeline(deps).run(input)) events.push(event);
  return events;
}

describe("pipeline graph", () => {
  let memory: FakeMemory;
  let deps: PipelineDeps;

  beforeEach(() => {
    memory = new FakeMemory();
    deps = {
      prompts: { load: async () => bundle },
      agent: role(agentReplying(REPLIES.writer)),
      judge: role({ complete: async () => REPLIES.judge }),
      researcher,
      memory,
      settings: { memory: { topK: 3, minOverlap: 1, snippetChars: 400 }, contentLocale: "en" },
    };
  });

  it("runs every step in order and commits the run to memory", async () => {
    const events = await collect(deps);
    assert.deepEqual(
      events.map((e) => e.step),
      [...PIPELINE_STEPS],
    );

    const research = events[0];
    assert.equal(research?.step, "research");
    if (research?.step === "research") {
      assert.equal(research.data.sources.length, 1);
      assert.deepEqual(research.data.insights?.keyFacts, ["fact"]);
    }
    assert.ok(events.at(-1)?.issues.some((i) => i.code === "RESEARCH_SEARCH_FAILED"));

    assert.deepEqual(memory.lookups, [["ai", { userId: "user-1", limit: 3, minOverlap: 1 }]]);
    const run = memory.saved[0];
    assert.ok(run);
    assert.equal(run.post.wordCount, 5);
    assert.equal(run.validation.score, 9);
    assert.equal(run.judge.overall, 8.2);
    assert.equal(run.judge.scores.toneMatch, 9);
  });

  it("stops after write when the writer fails, like the Python graph", async () => {
    deps.agent = role(agentReplying("not json at all"));
    const events = await collect(deps);
    assert.deepEqual(
      events.map((e) => e.step),
      ["research", "write"],
    );
    assert.equal(events[1]?.data, null);
    assert.ok(events[1]?.issues.some((i) => i.code === "WRITER_FAILED"));
    assert.equal(memory.saved.length, 0);
  });

  it("numbers each step's first run as iteration 1", async () => {
    const events = await collect(deps);
    assert.deepEqual(
      events.map((e) => e.iteration),
      PIPELINE_STEPS.map(() => 1),
    );
  });

  it("names the node when an exception escapes it", async () => {
    deps.memory = {
      ...memory,
      findRelevant: memory.findRelevant.bind(memory),
      save: async () => {
        throw new Error("database down");
      },
    };
    await assert.rejects(collect(deps), (error: unknown) => {
      assert.ok(error instanceof PipelineStepError);
      assert.equal(error.step, "memory");
      assert.equal(error.message, "database down");
      return true;
    });
  });

  it("asks the validator once more when its reply is missing a required field", async () => {
    const validatorReplies = ['{"score": 7}', REPLIES.validator];
    const writer = agentReplying(REPLIES.writer);
    let validatorCalls = 0;
    deps.agent = role({
      complete: async (request) => {
        if (request.system !== "Role: V") return writer.complete(request);
        validatorCalls += 1;
        return validatorReplies.shift() ?? "";
      },
    });
    const events = await collect(deps);
    assert.equal(validatorCalls, 2);
    const validate = events.find((e) => e.step === "validate");
    assert.equal(validate?.step === "validate" && validate.data.passed, true);
    assert.ok(!events.at(-1)?.issues.some((i) => i.code === "VALIDATOR_FAILED"));
  });

  it("passes unstructured research text to the writer and records RESEARCH_UNSTRUCTURED", async () => {
    const requests: ChatRequest[] = [];
    const writer = agentReplying(REPLIES.writer);
    deps.agent = role({
      complete: async (request) => {
        requests.push(request);
        return request.system === "Role: R" ? "Plain notes about ai" : writer.complete(request);
      },
    });
    const events = await collect(deps);
    const research = events[0];
    assert.equal(research?.step === "research" && research.data.insights, null);
    assert.ok(research?.issues.some((i) => i.code === "RESEARCH_UNSTRUCTURED"));
    const writing = requests.find((request) => request.system === "Role: W");
    assert.ok(writing?.user.includes("Plain notes about ai"));
  });

  it("records JUDGE_DISABLED and still saves when the judge is off", async () => {
    deps.judge = null;
    const events = await collect(deps);
    const judge = events.find((e) => e.step === "judge");
    assert.ok(judge?.issues.some((i) => i.code === "JUDGE_DISABLED"));
    assert.equal(memory.saved[0]?.judge.overall, null);
  });
});

describe("revising a post", () => {
  const research: ResearchData = {
    queries: ["ai news"],
    sources: [{ title: "T", url: "https://example.com" }],
    insights: { keyFacts: ["fact"], trendingAngles: [], credibleSources: [], hookOpportunities: [] },
  };
  const input = {
    topic: "ai",
    tone: "casual",
    postType: "story",
    promptVersion: "test",
    currentPost: "Old hook\n\nOld body.",
    feedback: "Make it shorter",
    research,
  };

  /** Records every request so the test can check which agent got which prompt. */
  function recording(writerReply: string) {
    const requests: ChatRequest[] = [];
    const agent = agentReplying(writerReply);
    const judgeRequests: ChatRequest[] = [];
    const deps: PipelineDeps = {
      prompts: { load: async () => bundle },
      agent: role({ complete: (request) => (requests.push(request), agent.complete(request)) }),
      judge: role({ complete: async (request) => (judgeRequests.push(request), REPLIES.judge) }),
      researcher: {
        searchAll: async () => assert.fail("revising must not search"),
      },
      memory: {
        findRelevant: async () => assert.fail("revising must not read memory"),
        save: async () => assert.fail("revising must not write memory"),
      },
      settings: { memory: { topK: 3, minOverlap: 1, snippetChars: 400 }, contentLocale: "en" },
    };
    return { deps, requests, judgeRequests };
  }

  it("rewrites with the writer and the revision task, then validates and judges the new post", async () => {
    const { deps, requests, judgeRequests } = recording(REPLIES.writer);

    const result = await createPipeline(deps).revise(input);

    const writer = requests.find((request) => request.system === "Role: W");
    assert.ok(writer);
    assert.ok(writer.user.startsWith("revise ai casual story Old hook"));
    assert.ok(writer.user.includes("Make it shorter"));
    assert.ok(writer.user.includes('"key_facts": [\n    "fact"'), "the saved research insights");
    const validator = requests.find((request) => request.system === "Role: V");
    assert.ok(validator?.user.startsWith("validate Hook line"), "the validator checks the revised post");
    assert.ok(judgeRequests[0]?.user.startsWith("judge Hook line"));
    assert.equal(
      requests.some((request) => request.system === "Role: R"),
      false,
      "no research agent",
    );

    assert.equal(result.post?.content, "Hook line\n\nBody text here.");
    assert.equal(result.post?.wordCount, 5);
    assert.equal(result.validation?.score, 9);
    assert.equal(result.judge?.overall, 8.2);
    assert.deepEqual(result.issues, []);
  });

  it("fails with WRITER_FAILED and skips validation and judging when the writer returns junk", async () => {
    const { deps, requests, judgeRequests } = recording("not json at all");

    const result = await createPipeline(deps).revise(input);

    assert.equal(result.post, null);
    assert.equal(result.validation, null);
    assert.equal(result.judge, null);
    assert.deepEqual(
      result.issues.map((entry) => [entry.step, entry.code]),
      [["write", "WRITER_FAILED"]],
    );
    assert.equal(
      requests.some((request) => request.system === "Role: V"),
      false,
    );
    assert.equal(judgeRequests.length, 0);
  });

  it("keeps the revised post and records warnings when the validator and judge fail", async () => {
    const { deps } = recording(REPLIES.writer);
    const agent = deps.agent.client;
    deps.agent = role({
      complete: (request) =>
        request.system === "Role: V" ? Promise.reject(new Error("503")) : agent.complete(request),
    });
    deps.judge = role({ complete: async () => "nope" });

    const result = await createPipeline(deps).revise({ ...input, research: null });

    assert.ok(result.post);
    assert.equal(result.validation?.score, null);
    assert.equal(result.judge?.overall, null);
    assert.deepEqual(
      result.issues.map((entry) => entry.code),
      ["VALIDATOR_FAILED", "JUDGE_FAILED"],
    );
  });
});
