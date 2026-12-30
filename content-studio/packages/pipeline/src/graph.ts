/**
 * TypeScript port of LinkedInPostGenerator._build_graph:
 *
 *   START → research → write ─ok→ validate → judge → memory → END
 *                           └failed→ END
 *
 * Nodes are pure with respect to their dependencies (prompts, LLM clients,
 * search, memory), which are injected so the graph can be tested with fakes.
 *
 * `revise` is the post-versions path: the writer rewrites an existing post from
 * the author's feedback (revision_task.md), then the same validate and judge
 * steps score it. No search and no memory reads or writes.
 */
import { Annotation, END, START, StateGraph } from "@langchain/langgraph";
import { startActiveObservation } from "@langfuse/tracing";
import {
  fill,
  type JudgeData,
  type PipelineIssue,
  type PipelineIssueCode,
  type PipelineStep,
  type PostData,
  type ResearchData,
  type StepEvent,
  type ValidationData,
} from "@studio/shared";
import { describeError, PipelineStepError } from "./errors";
import type { ChatClient } from "./llm";
import { formatMemoryContext, type MemoryStore } from "./memory";
import { emptyJudge, emptyValidation } from "./normalize";
import type { AgentProfile } from "./prompts/schema";
import type { PromptBundle, PromptStore } from "./prompts/store";
import type { Researcher } from "./research";
import {
  judgeOutputSchema,
  researchOutputSchema,
  validatorOutputSchema,
  writerOutputSchema,
} from "./schemas";
import { askStructured, StructuredOutputError, type Send } from "./structured";

export interface PipelineInput {
  runId: string;
  /** Owner of the run: memory only draws on this user's past posts. */
  userId: string;
  topic: string;
  tone: string;
  postType: string;
  promptVersion: string;
}

/** Input for revising a post: the run's settings, the text to change and the author's feedback. */
export interface RevisionInput {
  topic: string;
  tone: string;
  postType: string;
  /** The run's prompt version. */
  promptVersion: string;
  currentPost: string;
  feedback: string;
  /** The run's saved research; the writer and validator may only use these facts. */
  research: ResearchData | null;
}

/** `post` is null when the writer failed; validation and judging only run on a post. */
export interface RevisionResult {
  post: PostData | null;
  validation: ValidationData | null;
  judge: JudgeData | null;
  issues: PipelineIssue[];
}

/** A model plus the sampling settings it runs with. */
export interface LlmRole {
  client: ChatClient;
  model: string;
  temperature: number;
  maxTokens: number;
}

export interface PipelineSettings {
  memory: { topK: number; minOverlap: number; snippetChars: number };
  /** BCP-47 locale of the generated posts; used for word counting. */
  contentLocale: string;
}

export interface PipelineDeps {
  prompts: Pick<PromptStore, "load">;
  agent: LlmRole;
  /** null disables the judge (JUDGE_ENABLED=false). */
  judge: LlmRole | null;
  researcher: Researcher;
  memory: MemoryStore;
  settings: PipelineSettings;
}

interface ResearchOutput extends ResearchData {
  /** Exactly what the writer and validator are given. Kept in graph state only. */
  insightsText: string;
}

// State keys must differ from node names (LangGraph treats both as channels).
const PipelineState = Annotation.Root({
  input: Annotation<PipelineInput>(),
  researchOutput: Annotation<ResearchOutput | undefined>(),
  writerOutput: Annotation<PostData | undefined>(),
  validatorOutput: Annotation<ValidationData | undefined>(),
  judgeOutput: Annotation<JudgeData | undefined>(),
  issues: Annotation<PipelineIssue[]>({
    reducer: (current, update) => current.concat(update),
    default: () => [],
  }),
});
type State = typeof PipelineState.State;

/** What a node returns: a partial state. Narrower than LangGraph's Update type on purpose. */
interface NodeUpdate {
  researchOutput?: ResearchOutput;
  writerOutput?: PostData;
  validatorOutput?: ValidationData;
  judgeOutput?: JudgeData;
  issues?: PipelineIssue[];
}

/**
 * Runs a node inside its own trace span (a no-op without a tracer) and tags anything it throws
 * with the node's step (see PipelineStepError).
 */
function inStep(step: PipelineStep, node: (state: State) => Promise<NodeUpdate>) {
  return (state: State): Promise<NodeUpdate> =>
    startActiveObservation(step, async (span) => {
      try {
        const update = await node(state);
        span.update({
          output: update,
          ...(update.issues?.length ? { level: "WARNING" as const, statusMessage: issueCodes(update) } : {}),
        });
        return update;
      } catch (error) {
        span.update({ level: "ERROR", statusMessage: describeError(error) });
        throw error instanceof PipelineStepError ? error : new PipelineStepError(step, error);
      }
    });
}

function issueCodes(update: NodeUpdate): string {
  return (update.issues ?? []).map((entry) => entry.code).join(", ");
}

function issue(step: PipelineStep, code: PipelineIssueCode, detail: string | null): PipelineIssue {
  return { step, code, detail };
}

function required<T>(value: T | undefined, name: string): T {
  if (value === undefined) throw new Error(`pipeline state is missing ${name}`);
  return value;
}

function publicResearch({ insightsText: _omit, ...research }: ResearchOutput): ResearchData {
  return research;
}

/**
 * Research as the writer and validator see it when only the saved run is left (the
 * agent's raw text is not stored): the parsed insights plus the sources, in the
 * research task's JSON shape.
 */
export function formatSavedResearch(research: ResearchData | null): string {
  const insights = research?.insights;
  return JSON.stringify(
    {
      key_facts: insights?.keyFacts ?? [],
      trending_angles: insights?.trendingAngles ?? [],
      credible_sources: insights?.credibleSources ?? [],
      hook_opportunities: insights?.hookOpportunities ?? [],
      sources: research?.sources ?? [],
    },
    null,
    2,
  );
}

export function createPipeline(deps: PipelineDeps) {
  const { prompts, agent, judge, researcher, memory, settings } = deps;

  const writerSchema = writerOutputSchema(settings.contentLocale);

  /** Sends user messages to one agent persona (system prompt filled from its profile). */
  function agentSend(name: string, bundle: PromptBundle, profile: AgentProfile): Send {
    const system = fill(bundle.pipeline.agentSystemPrompt, { ...profile });
    return (user, responseFormat, attempt) =>
      agent.client.complete({
        model: agent.model,
        temperature: agent.temperature,
        maxTokens: agent.maxTokens,
        system,
        user,
        responseFormat,
        trace: { name: `${name}-agent`, attempt },
      });
  }

  async function research(state: State): Promise<NodeUpdate> {
    const { topic, postType, promptVersion } = state.input;
    const bundle = await prompts.load(promptVersion);
    const queries = bundle.pipeline.researchQueries.map((query) => fill(query, { topic }));
    const outcomes = await startActiveObservation(
      "web-search",
      async (search) => {
        search.update({ input: queries });
        const results = await researcher.searchAll(queries);
        search.update({
          output: results.map(({ query, sources, error }) => ({ query, sources: sources.length, error })),
        });
        return results;
      },
      { asType: "retriever" },
    );

    const issues = outcomes.flatMap((outcome) =>
      outcome.error
        ? [issue("research", "RESEARCH_SEARCH_FAILED", `${outcome.query}: ${outcome.error}`)]
        : [],
    );
    const sources = outcomes.flatMap((outcome) => outcome.sources);
    // Same JSON shape the Python pipeline gave research_task.md.
    const researchData = JSON.stringify({ topic, key_facts: [], trending_angles: [], sources }, null, 2);

    let insightsText = "";
    let insights: ResearchData["insights"] = null;
    try {
      const reply = await askStructured(
        researchOutputSchema,
        "research",
        fill(bundle.tasks.research, { topic, post_type: postType, research_data: researchData }),
        agentSend("research", bundle, bundle.agents.research),
      );
      insightsText = reply.reply;
      insights = reply.value;
    } catch (error) {
      if (!(error instanceof StructuredOutputError)) {
        issues.push(issue("research", "RESEARCH_SYNTHESIS_FAILED", describeError(error)));
      } else if (error.lastReply.trim()) {
        // The writer can still use the text; only the parsed insights (for display) are lost.
        insightsText = error.lastReply;
        issues.push(issue("research", "RESEARCH_UNSTRUCTURED", error.message));
      }
    }
    if (!insightsText.trim()) {
      if (!issues.some((entry) => entry.code === "RESEARCH_SYNTHESIS_FAILED")) {
        issues.push(issue("research", "RESEARCH_SYNTHESIS_EMPTY", null));
      }
      insightsText = researchData; // Fall back to the raw search results, as before.
    }

    return {
      researchOutput: {
        queries,
        sources: sources.map(({ title, url }) => ({ title, url })),
        insights,
        insightsText,
      },
      issues,
    };
  }

  async function write(state: State): Promise<NodeUpdate> {
    const { userId, topic, tone, postType, promptVersion } = state.input;
    const bundle = await prompts.load(promptVersion);
    const researchOutput = required(state.researchOutput, "researchOutput");
    const past = await memory.findRelevant(topic, {
      userId,
      limit: settings.memory.topK,
      minOverlap: settings.memory.minOverlap,
    });
    const task = fill(bundle.tasks.writing, {
      topic,
      tone,
      post_type: postType,
      research_insights: researchOutput.insightsText,
      memory_context: formatMemoryContext(past, bundle.pipeline.memoryContext, settings.memory.snippetChars),
    });
    try {
      const reply = await askStructured(
        writerSchema,
        "writer",
        task,
        agentSend("writer", bundle, bundle.agents.writer),
      );
      return { writerOutput: reply.value };
    } catch (error) {
      return { issues: [issue("write", "WRITER_FAILED", describeError(error))] };
    }
  }

  const routeAfterWrite = (state: State) => (state.writerOutput ? "ok" : "failed");

  /** The validator on one post. A failure is recorded, and the run carries on unvalidated. */
  async function validatePost(post: {
    content: string;
    insightsText: string;
    tone: string;
    promptVersion: string;
  }): Promise<{ validation: ValidationData; issues: PipelineIssue[] }> {
    const bundle = await prompts.load(post.promptVersion);
    const task = fill(bundle.tasks.validation, {
      post_content: post.content,
      research_insights: post.insightsText,
      tone: post.tone,
    });
    try {
      const reply = await askStructured(
        validatorOutputSchema,
        "validator",
        task,
        agentSend("validator", bundle, bundle.agents.validator),
      );
      return { validation: reply.value, issues: [] };
    } catch (error) {
      return {
        validation: emptyValidation(),
        issues: [issue("validate", "VALIDATOR_FAILED", describeError(error))],
      };
    }
  }

  /** The independent judge on one post. A failure is recorded, and the post stays unscored. */
  async function judgeContent(post: {
    content: string;
    topic: string;
    tone: string;
    postType: string;
    promptVersion: string;
  }): Promise<{ judge: JudgeData; issues: PipelineIssue[] }> {
    if (!judge) {
      return { judge: emptyJudge(null), issues: [issue("judge", "JUDGE_DISABLED", null)] };
    }
    const bundle = await prompts.load(post.promptVersion);
    const prompt = fill(bundle.judge, {
      post_content: post.content,
      topic: post.topic,
      tone: post.tone,
      post_type: post.postType,
    });
    // The judge gets a single user message, no persona (as in the Python version).
    const send: Send = (user, responseFormat, attempt) =>
      judge.client.complete({
        model: judge.model,
        temperature: judge.temperature,
        maxTokens: judge.maxTokens,
        user,
        responseFormat,
        trace: { name: "judge-agent", attempt },
      });
    try {
      const reply = await askStructured(judgeOutputSchema(judge.model), "judge", prompt, send);
      return { judge: reply.value, issues: [] };
    } catch (error) {
      return {
        judge: emptyJudge(judge.model),
        issues: [issue("judge", "JUDGE_FAILED", describeError(error))],
      };
    }
  }

  async function validate(state: State): Promise<NodeUpdate> {
    const { validation, issues } = await validatePost({
      content: required(state.writerOutput, "writerOutput").content,
      insightsText: required(state.researchOutput, "researchOutput").insightsText,
      tone: state.input.tone,
      promptVersion: state.input.promptVersion,
    });
    return { validatorOutput: validation, ...(issues.length > 0 ? { issues } : {}) };
  }

  async function judgePost(state: State): Promise<NodeUpdate> {
    const { topic, tone, postType, promptVersion } = state.input;
    const { judge: judgeOutput, issues } = await judgeContent({
      content: required(state.writerOutput, "writerOutput").content,
      topic,
      tone,
      postType,
      promptVersion,
    });
    return { judgeOutput, ...(issues.length > 0 ? { issues } : {}) };
  }

  async function remember(state: State): Promise<NodeUpdate> {
    await memory.save({
      runId: state.input.runId,
      research: publicResearch(required(state.researchOutput, "researchOutput")),
      post: required(state.writerOutput, "writerOutput"),
      validation: required(state.validatorOutput, "validatorOutput"),
      judge: required(state.judgeOutput, "judgeOutput"),
      issues: state.issues,
    });
    return {};
  }

  // Compiled once per process and reused for every job.
  const graph = new StateGraph(PipelineState)
    .addNode("research" satisfies PipelineStep, inStep("research", research))
    .addNode("write" satisfies PipelineStep, inStep("write", write))
    .addNode("validate" satisfies PipelineStep, inStep("validate", validate))
    .addNode("judge" satisfies PipelineStep, inStep("judge", judgePost))
    .addNode("memory" satisfies PipelineStep, inStep("memory", remember))
    .addEdge(START, "research")
    .addEdge("research", "write")
    .addConditionalEdges("write", routeAfterWrite, { ok: "validate", failed: END })
    .addEdge("validate", "judge")
    .addEdge("judge", "memory")
    .addEdge("memory", END)
    .compile();

  /**
   * Runs the graph and yields one StepEvent per finished node, numbered by how many times that
   * node has run. A node that throws ends the run with a PipelineStepError naming the node.
   */
  async function* run(
    input: PipelineInput,
    options: { signal?: AbortSignal } = {},
  ): AsyncGenerator<StepEvent> {
    const issues: PipelineIssue[] = [];
    const runs = new Map<PipelineStep, number>();
    const next = (step: PipelineStep) => {
      const iteration = (runs.get(step) ?? 0) + 1;
      runs.set(step, iteration);
      return iteration;
    };
    const stream = await graph.stream(
      { input },
      { streamMode: "updates", ...(options.signal ? { signal: options.signal } : {}) },
    );
    for await (const chunk of stream) {
      for (const [node, raw] of Object.entries(chunk as Record<string, NodeUpdate | undefined>)) {
        const update = raw ?? {};
        if (update.issues) issues.push(...update.issues);
        const soFar = [...issues];
        switch (node) {
          case "research":
            yield {
              step: "research",
              iteration: next("research"),
              data: publicResearch(required(update.researchOutput, "researchOutput")),
              issues: soFar,
            };
            break;
          case "write":
            yield {
              step: "write",
              iteration: next("write"),
              data: update.writerOutput ?? null,
              issues: soFar,
            };
            break;
          case "validate":
            yield {
              step: "validate",
              iteration: next("validate"),
              data: required(update.validatorOutput, "validatorOutput"),
              issues: soFar,
            };
            break;
          case "judge":
            yield {
              step: "judge",
              iteration: next("judge"),
              data: required(update.judgeOutput, "judgeOutput"),
              issues: soFar,
            };
            break;
          case "memory":
            yield { step: "memory", iteration: next("memory"), data: null, issues: soFar };
            break;
          default:
            break; // Internal LangGraph channels; nothing to report.
        }
      }
    }
  }

  /**
   * Rewrites a post from the author's feedback with the writer agent, then validates and
   * judges the result like a new run. Returns `post: null` (and WRITER_FAILED) when the
   * writer gives nothing usable.
   */
  async function revise(input: RevisionInput): Promise<RevisionResult> {
    const bundle = await prompts.load(input.promptVersion);
    const insightsText = formatSavedResearch(input.research);
    const task = fill(bundle.tasks.revision, {
      topic: input.topic,
      tone: input.tone,
      post_type: input.postType,
      current_post: input.currentPost,
      feedback: input.feedback,
      research_insights: insightsText,
    });
    let post: PostData;
    try {
      post = (
        await askStructured(writerSchema, "writer", task, agentSend("writer", bundle, bundle.agents.writer))
      ).value;
    } catch (error) {
      return {
        post: null,
        validation: null,
        judge: null,
        issues: [issue("write", "WRITER_FAILED", describeError(error))],
      };
    }
    const [validated, judged] = await Promise.all([
      validatePost({
        content: post.content,
        insightsText,
        tone: input.tone,
        promptVersion: input.promptVersion,
      }),
      judgeContent({ ...input, content: post.content }),
    ]);
    return {
      post,
      validation: validated.validation,
      judge: judged.judge,
      issues: [...validated.issues, ...judged.issues],
    };
  }

  return { run, revise };
}

export type Pipeline = ReturnType<typeof createPipeline>;
