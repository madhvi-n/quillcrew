/**
 * Placeholders for a step whose agent failed or is turned off: the run carries on, and the
 * step's scores stay null. Agent replies themselves are parsed in schemas.ts.
 */
import { JUDGE_CRITERIA, type JudgeCriterion, type JudgeData, type ValidationData } from "@studio/shared";

export function emptyValidation(): ValidationData {
  return {
    passed: null,
    score: null,
    accuracyIssues: [],
    qualityIssues: [],
    cringeFlags: [],
    suggestions: [],
    verdict: null,
  };
}

export function emptyJudge(model: string | null): JudgeData {
  return {
    model,
    scores: Object.fromEntries(JUDGE_CRITERIA.map((criterion) => [criterion, null])) as Record<
      JudgeCriterion,
      null
    >,
    overall: null,
    strengths: [],
    weaknesses: [],
    deductions: [],
    verdict: null,
  };
}
