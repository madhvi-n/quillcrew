/**
 * zod schemas for every agent's JSON reply. The snake_case keys are the contract with the
 * prompt files: each one is a key the prompt asks the model to return.
 *
 * Fields the graph routes on (the post, the validator's verdict and score, the judge's overall
 * score) are required: a reply without them fails, and the agent is asked once to fix it (see
 * structured.ts). Lists that are only displayed stay lenient: a missing list is empty and
 * entries that aren't text are dropped, as before.
 *
 * Each schema's input side doubles as the JSON Schema sent with `response_format`, so only
 * union + transform is used for coercion (z.preprocess would make the input side `unknown`).
 */
import {
  JUDGE_CRITERIA,
  countWords,
  firstLine,
  parseScore,
  type JudgeCriterion,
  type JudgeData,
  type PostData,
  type ResearchInsights,
  type ValidationData,
} from "@studio/shared";
import { z } from "zod";

/** A trimmed string, or null when it is missing, blank or not a string. */
const optionalText = z
  .unknown()
  .optional()
  .transform((value) => (typeof value === "string" && value.trim() !== "" ? value.trim() : null));

/** The non-blank strings of a list; a missing list is empty. */
const textList = z
  .array(z.unknown())
  .optional()
  .transform((list) =>
    (list ?? []).flatMap((item) => (typeof item === "string" && item.trim() !== "" ? [item.trim()] : [])),
  );

/** A 0–10 score, as a number or text such as "9/10". */
const score = z.union([z.number(), z.string()]).transform((value, ctx) => {
  const parsed = parseScore(value);
  if (parsed === null) {
    ctx.addIssue({ code: "custom", message: "expected a score from 0 to 10" });
    return z.NEVER;
  }
  return parsed;
});

/** A score the run can do without: anything unreadable becomes null. */
const optionalScore = z
  .union([z.number(), z.string()])
  .optional()
  .transform((value) => parseScore(value));

/** true/false, also accepted as the strings "true" and "false". */
const bool = z
  .union([z.boolean(), z.enum(["true", "false", "True", "False", "TRUE", "FALSE"])])
  .transform((value) => value === true || (typeof value === "string" && value.toLowerCase() === "true"));

/** research_task.md. Null insights when every list is empty (nothing worth showing). */
export const researchOutputSchema = z
  .object({
    key_facts: textList,
    trending_angles: textList,
    credible_sources: textList,
    hook_opportunities: textList,
  })
  .transform((raw): ResearchInsights | null => {
    const insights: ResearchInsights = {
      keyFacts: raw.key_facts,
      trendingAngles: raw.trending_angles,
      credibleSources: raw.credible_sources,
      hookOpportunities: raw.hook_opportunities,
    };
    return Object.values(insights).some((list) => list.length > 0) ? insights : null;
  });

/** writing_task.md and revision_task.md. Word counts depend on the content locale. */
export function writerOutputSchema(contentLocale: string) {
  return z
    .object({
      post_content: z.string().trim().min(1, "post_content is empty"),
      hook: optionalText,
      facts_used: textList,
    })
    .transform((raw): PostData => ({
      content: raw.post_content,
      hook: raw.hook ?? firstLine(raw.post_content),
      wordCount: countWords(raw.post_content, contentLocale),
      factsUsed: raw.facts_used,
    }));
}

/** validation_task.md. `passed` and `score` are required: the revision loop routes on them. */
export const validatorOutputSchema = z
  .object({
    validation_passed: bool,
    score,
    accuracy_issues: textList,
    quality_issues: textList,
    cringe_flags: textList,
    suggestions: textList,
    final_verdict: optionalText,
  })
  .transform((raw): ValidationData => ({
    passed: raw.validation_passed,
    score: raw.score,
    accuracyIssues: raw.accuracy_issues,
    qualityIssues: raw.quality_issues,
    cringeFlags: raw.cringe_flags,
    suggestions: raw.suggestions,
    verdict: raw.final_verdict,
  }));

/** judge_prompt.md asks for one `<criterion>_score` per criterion. */
const JUDGE_SCORE_KEYS = {
  hook: "hook_score",
  authenticity: "authenticity_score",
  clarity: "clarity_score",
  engagement: "engagement_score",
  toneMatch: "tone_match_score",
} as const satisfies Record<JudgeCriterion, string>;

/** judge_prompt.md. `overall_score` is required: the quality threshold reads it. */
export function judgeOutputSchema(model: string) {
  return z
    .object({
      hook_score: optionalScore,
      authenticity_score: optionalScore,
      clarity_score: optionalScore,
      engagement_score: optionalScore,
      tone_match_score: optionalScore,
      overall_score: score,
      strengths: textList,
      weaknesses: textList,
      deductions: textList,
      verdict: optionalText,
    })
    .transform((raw): JudgeData => ({
      model,
      scores: Object.fromEntries(
        JUDGE_CRITERIA.map((criterion) => [criterion, raw[JUDGE_SCORE_KEYS[criterion]]]),
      ) as Record<JudgeCriterion, number | null>,
      overall: raw.overall_score,
      strengths: raw.strengths,
      weaknesses: raw.weaknesses,
      deductions: raw.deductions,
      verdict: raw.verdict,
    }));
}

/**
 * The research quality gate's verdict (blueprint §3.1). Its prompt and node come with the
 * research gate; `missingInformation` is what new search queries will be generated from.
 */
export const researchEvaluationSchema = z
  .object({
    sufficient: bool,
    relevance_score: score,
    source_count: z.number().int().min(0),
    missing_information: textList,
    feedback: z.string().trim(),
  })
  .transform((raw) => ({
    sufficient: raw.sufficient,
    relevanceScore: raw.relevance_score,
    sourceCount: raw.source_count,
    missingInformation: raw.missing_information,
    feedback: raw.feedback,
  }));

export type ResearchEvaluation = z.output<typeof researchEvaluationSchema>;
