/**
 * Data transfer objects: the JSON shapes the API returns and the web app reads.
 * Dates travel as ISO-8601 strings; the UI formats them per locale.
 */
import type {
  GenerationSource,
  GenerationStatus,
  JudgeCriterion,
  PipelineStep,
  PostType,
  PostVersionSource,
  PromptFileKind,
  Tone,
} from "./catalog";
import type { ApiErrorCode, PipelineIssueCode } from "./errors";

/* ── Pipeline outputs ─────────────────────────────────────────────────────── */

export interface ResearchSource {
  title: string;
  url: string;
}

export interface ResearchInsights {
  keyFacts: string[];
  trendingAngles: string[];
  credibleSources: string[];
  hookOpportunities: string[];
}

export interface ResearchData {
  queries: string[];
  sources: ResearchSource[];
  /** Parsed from the research agent's JSON; null when it returned something else. */
  insights: ResearchInsights | null;
}

export interface PostData {
  content: string;
  hook: string;
  /** Counted with Intl.Segmenter, not taken from the model's own estimate. */
  wordCount: number;
  factsUsed: string[];
}

export interface ValidationData {
  passed: boolean | null;
  score: number | null;
  accuracyIssues: string[];
  qualityIssues: string[];
  cringeFlags: string[];
  suggestions: string[];
  verdict: string | null;
}

export interface JudgeData {
  model: string | null;
  scores: Record<JudgeCriterion, number | null>;
  overall: number | null;
  strengths: string[];
  weaknesses: string[];
  deductions: string[];
  verdict: string | null;
}

export interface PipelineIssue {
  step: PipelineStep;
  code: PipelineIssueCode;
  /** Technical detail for operators (exception message). Not translated. */
  detail: string | null;
}

export interface GenerationFailure {
  step: PipelineStep | null;
  code: PipelineIssueCode;
  detail: string | null;
}

/* ── Generations ──────────────────────────────────────────────────────────── */

export interface GenerationSummary {
  id: string;
  status: GenerationStatus;
  source: GenerationSource;
  currentStep: PipelineStep | null;
  topic: string;
  /** A catalog value for Studio runs; imported CLI runs may hold free text. */
  tone: Tone | (string & {});
  postType: PostType | (string & {});
  promptVersion: string;
  hook: string | null;
  validatorScore: number | null;
  judgeScore: number | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface GenerationDetail extends GenerationSummary {
  attempts: number;
  agentModel: string | null;
  judgeModel: string | null;
  research: ResearchData | null;
  post: PostData | null;
  validation: ValidationData | null;
  judge: JudgeData | null;
  issues: PipelineIssue[];
  failure: GenerationFailure | null;
  startedAt: string | null;
  /** Every step that finished, in order. A step can appear more than once (a retry or revision loop). */
  steps: StepRun[];
}

/** One finished run of a pipeline step. `iteration` counts that step's runs, from 1. */
export interface StepRun {
  step: PipelineStep;
  iteration: number;
  finishedAt: string;
}

/**
 * One finished pipeline step, pushed to the browser over SSE. `issues` is the full list so far.
 * `iteration` is 1 the first time a step runs and goes up each time the graph loops back to it.
 */
export type StepEvent = { iteration: number; issues: PipelineIssue[] } & (
  | { step: "research"; data: ResearchData }
  | { step: "write"; data: PostData | null }
  | { step: "validate"; data: ValidationData }
  | { step: "judge"; data: JudgeData }
  | { step: "memory"; data: null }
);

export interface StreamEndEvent {
  status: GenerationStatus;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

/* ── Post versions and share links ────────────────────────────────────── */

export interface PostVersionFailure {
  code: PipelineIssueCode;
  detail: string | null;
}

/** One version of a successful run's post. Version 1 is the run's own post. */
export interface PostVersion {
  id: string;
  generationId: string;
  number: number;
  source: PostVersionSource;
  status: GenerationStatus;
  /** Null while an improvement is queued or running, or when it failed. */
  content: string | null;
  hook: string | null;
  wordCount: number | null;
  /** The author's instruction (IMPROVED only). */
  feedback: string | null;
  basedOnVersionId: string | null;
  validatorScore: number | null;
  judgeScore: number | null;
  validation: ValidationData | null;
  judge: JudgeData | null;
  issues: PipelineIssue[];
  failure: PostVersionFailure | null;
  agentModel: string | null;
  judgeModel: string | null;
  createdAt: string;
  updatedAt: string;
}

/** A share link as its owner sees it. The token itself is never stored, so it is not here. */
export interface PostShare {
  id: string;
  createdAt: string;
  revokedAt: string | null;
}

/** Returned once, when the link is created: `token` goes in the public URL (/s/<token>). */
export interface CreatedPostShare extends PostShare {
  token: string;
}

export interface PostSuggestion {
  id: string;
  /** The version the visitor was shown, if it still exists. */
  versionId: string | null;
  versionNumber: number | null;
  authorName: string | null;
  body: string;
  createdAt: string;
  resolvedAt: string | null;
}

/** What a share link shows: no owner details, scores or research. */
export interface SharedPost {
  topic: string;
  tone: Tone | (string & {});
  postType: PostType | (string & {});
  /** The latest successful version. */
  version: { number: number; content: string } | null;
}

/* ── Catalog / insights / prompts ─────────────────────────────────────────── */

export interface Catalog {
  tones: readonly Tone[];
  postTypes: readonly PostType[];
  promptVersions: string[];
  defaults: { tone: Tone; postType: PostType; promptVersion: string };
  limits: { topicMaxLength: number };
}

export interface InsightsGroup {
  key: string;
  count: number;
  avgValidator: number | null;
  avgJudge: number | null;
}

export interface InsightsTrendPoint {
  /** Calendar day (YYYY-MM-DD) in `trend.timeZone`. */
  day: string;
  count: number;
  avgValidator: number | null;
  avgJudge: number | null;
}

/** Average scores over one set of successful runs. Criteria come from the judge's JSON. */
export interface PromptVersionScores {
  count: number;
  avgJudge: number | null;
  avgValidator: number | null;
  criteria: Record<JudgeCriterion, number | null>;
}

export interface InsightsPromptVersion {
  version: string;
  /** Every successful run with this prompt version. */
  all: PromptVersionScores;
  /** Runs queued by `npm run eval`: the same topic set for every version, so the fair comparison. */
  eval: PromptVersionScores;
}

export interface Insights {
  totals: { all: number; byStatus: Record<GenerationStatus, number> };
  averages: { validator: number | null; judge: number | null; scoredRuns: number };
  byTone: InsightsGroup[];
  byPostType: InsightsGroup[];
  /** One row per prompt version, in natural order (v1, v2, …, v10). */
  byPromptVersion: InsightsPromptVersion[];
  trend: { timeZone: string; days: number; points: InsightsTrendPoint[] };
  largestGap: {
    id: string;
    topic: string;
    validatorScore: number;
    judgeScore: number;
    gap: number;
  } | null;
}

export interface PromptFileSummary {
  name: string;
  kind: PromptFileKind;
  bytes: number;
}

export interface PromptFile extends PromptFileSummary {
  content: string;
  placeholders: string[];
}

export interface PromptVersionSummary {
  version: string;
  isDefault: boolean;
  files: PromptFileSummary[];
}

export interface PromptVersionDetail {
  version: string;
  isDefault: boolean;
  files: PromptFile[];
}

/* ── Envelopes ────────────────────────────────────────────────────────────── */

export interface ApiSuccess<T> {
  data: T;
}

export interface ApiFieldIssue {
  path: string;
  code: string;
  message: string;
}

export interface ApiErrorBody {
  error: {
    code: ApiErrorCode;
    message: string;
    details?: ApiFieldIssue[];
  };
}
