import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LangfuseOtelSpanAttributes as Attr } from "@langfuse/tracing";
import { createChatClient, createPipeline, type PromptBundle } from "@studio/pipeline";
import type { GenerationJobData } from "@studio/shared";
import type { ReadableSpan, SpanExporter } from "@opentelemetry/sdk-trace-node";
import type { Job } from "bullmq";
import { pino } from "pino";
import { createProcessor, type ProcessorDeps } from "./processor";
import { createLangfuseTracing } from "./tracing";

/** Keeps every exported span; unlike InMemorySpanExporter, survives the provider's shutdown. */
class RecordingExporter implements SpanExporter {
  spans: ReadableSpan[] = [];
  export(spans: ReadableSpan[], done: (result: { code: number }) => void): void {
    this.spans.push(...spans);
    done({ code: 0 });
  }
  async shutdown(): Promise<void> {}
  async forceFlush(): Promise<void> {}
}

const bundle: PromptBundle = {
  version: "v9",
  agents: {
    research: { role: "R", goal: "g", backstory: "b" },
    writer: { role: "W", goal: "g", backstory: "b" },
    validator: { role: "V", goal: "g", backstory: "b" },
  },
  tasks: {
    research: "research $topic",
    writing: "write $topic",
    validation: "validate $post_content",
    revision: "revise $current_post",
  },
  judge: "judge $post_content",
  pipeline: {
    researchQueries: ["$topic news"],
    agentSystemPrompt: "Role: $role",
    memoryContext: { empty: "none", header: "H", entry: "E $index", notAvailable: "N/A" },
  },
};

const REPLIES: Record<string, string> = {
  "Role: R": '{"key_facts": ["fact"]}',
  "Role: W": '{"post_content": "Hook\\n\\nBody.", "hook": "Hook"}',
  "Role: V": '{"validation_passed": true, "score": 9}',
  judge: '{"overall_score": 8.2}',
};

/** An OpenAI-compatible endpoint that answers by system prompt and reports token usage. */
const fakeFetch: typeof fetch = async (_url, init) => {
  const body = JSON.parse(String(init?.body)) as {
    model: string;
    messages: { role: string; content: string }[];
  };
  const system = body.messages.find((message) => message.role === "system")?.content ?? "judge";
  return new Response(
    JSON.stringify({
      id: "c1",
      object: "chat.completion",
      created: 0,
      model: body.model,
      choices: [
        { index: 0, message: { role: "assistant", content: REPLIES[system] }, finish_reason: "stop" },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
};

describe("Langfuse tracing", () => {
  it("traces a run: one span per step, a generation with token usage per LLM call, and scores", async () => {
    const exporter = new RecordingExporter();
    const scores: { name: string; value: number }[] = [];
    const tracing = createLangfuseTracing(
      {
        publicKey: "pk",
        secretKey: "sk",
        baseUrl: "http://127.0.0.1:9",
        environment: "test",
        release: "0.0.0",
      },
      { exporter, createScore: ({ name, value }) => void scores.push({ name, value }) },
    );
    const client = createChatClient({
      baseURL: "http://llm.test",
      apiKey: "k",
      timeoutMs: 5_000,
      maxRetries: 0,
      fetch: fakeFetch,
    });
    const role = { client, model: "gemini-test", temperature: 0, maxTokens: 100 };
    const pipeline = createPipeline({
      prompts: { load: async () => bundle },
      agent: role,
      judge: role,
      researcher: {
        searchAll: async (queries) => queries.map((query) => ({ query, sources: [], error: null })),
      },
      memory: { findRelevant: async () => [], save: async () => {} },
      settings: { memory: { topK: 3, minOverlap: 1, snippetChars: 400 }, contentLocale: "en" },
    });
    const repo: ProcessorDeps["repo"] = {
      findRunInput: async (id) => ({
        id,
        userId: "user-1",
        status: "QUEUED",
        source: "EVAL",
        topic: "ai",
        tone: "casual",
        postType: "story",
        promptVersion: "v9",
      }),
      markRunning: async () => {},
      saveStep: async () => {},
      fail: async () => true,
    };
    const job = {
      id: "job-1",
      data: { generationId: "gen-1" },
      attemptsMade: 0,
      opts: { attempts: 1 },
      updateProgress: async () => {},
    } as unknown as Job<GenerationJobData>;

    await createProcessor({
      repo,
      pipeline,
      models: { agent: "gemini-test", judge: "gemini-test" },
      logger: pino({ level: "silent" }),
      tracing,
    })(job);
    await tracing.shutdown();

    const byName = (name: string) => exporter.spans.filter((span) => span.name === name);
    const root = byName("generate-post")[0];
    assert.ok(root, "a root span for the job");
    assert.equal(root.attributes[Attr.TRACE_USER_ID], "user-1");
    assert.equal(root.attributes[Attr.TRACE_SESSION_ID], "gen-1");
    assert.deepEqual(root.attributes[Attr.TRACE_TAGS], ["v9", "eval", "casual", "story"]);

    const rootId = root.spanContext().spanId;
    for (const step of ["research", "write", "validate", "judge", "memory"]) {
      const span = byName(step)[0];
      assert.equal(span?.parentSpanContext?.spanId, rootId, `${step} nests under the job`);
    }

    const writer = byName("writer-agent")[0];
    assert.ok(writer, "the writer's LLM call");
    assert.equal(writer.parentSpanContext?.spanId, byName("write")[0]?.spanContext().spanId);
    assert.equal(writer.attributes[Attr.OBSERVATION_TYPE], "generation");
    assert.equal(writer.attributes[Attr.OBSERVATION_MODEL], "gemini-test");
    assert.deepEqual(JSON.parse(String(writer.attributes[Attr.OBSERVATION_USAGE_DETAILS])), {
      input: 10,
      output: 5,
      total: 15,
    });
    assert.equal(byName("web-search")[0]?.attributes[Attr.OBSERVATION_TYPE], "retriever");

    assert.deepEqual(scores, [
      { name: "validator_score", value: 9 },
      { name: "validation_passed", value: 1 },
      { name: "judge_overall", value: 8.2 },
    ]);
  });
});
