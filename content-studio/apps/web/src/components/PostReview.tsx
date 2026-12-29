import { JUDGE_CRITERIA, type JudgeData, type ValidationData } from "@studio/shared";
import { useTranslations } from "next-intl";
import { ScoreBar } from "./ScoreBar";

type FeedbackKey =
  | "suggestions"
  | "accuracyIssues"
  | "qualityIssues"
  | "cringeFlags"
  | "strengths"
  | "weaknesses"
  | "deductions";

interface ReviewProps {
  /** Makes heading ids unique on the page. */
  id: string;
  validation: ValidationData | null;
  judge: JudgeData | null;
}

/** The validator's and judge's scores for one post (a run, or one of its versions). */
export function ScoresPanel({
  id,
  validation,
  judge,
  validatorScore = null,
  judgeScore = null,
}: ReviewProps & { validatorScore?: number | null; judgeScore?: number | null }) {
  const t = useTranslations("result");
  const tCriteria = useTranslations("judgeCriteria");
  if (!validation && !judge) return null;
  const hasCriteria = judge !== null && JUDGE_CRITERIA.some((criterion) => judge.scores[criterion] !== null);

  return (
    <section className="panel" aria-labelledby={`scores-${id}`}>
      <h3 id={`scores-${id}`}>{t("scores")}</h3>
      <div className="scores">
        <ScoreBar label={t("validator")} score={validation?.score ?? validatorScore} emphasis />
        <ScoreBar label={t("judge")} score={judge?.overall ?? judgeScore} emphasis />
        {hasCriteria &&
          JUDGE_CRITERIA.map((criterion) => (
            <ScoreBar key={criterion} label={tCriteria(criterion)} score={judge.scores[criterion]} />
          ))}
      </div>
      <ul className="meta-list">
        {validation?.verdict && (
          <li>
            {t("validator")} · {t("verdict", { verdict: validation.verdict })}
          </li>
        )}
        {judge?.verdict && (
          <li>
            {t("judge")} · {t("verdict", { verdict: judge.verdict })}
          </li>
        )}
        {judge?.model && <li>{t("judgedBy", { model: judge.model })}</li>}
      </ul>
    </section>
  );
}

/** The validator's suggestions and issues and the judge's strengths and weaknesses, when there are any. */
export function FeedbackPanel({ id, validation, judge }: ReviewProps) {
  const t = useTranslations("result");
  const feedback: Array<{ key: FeedbackKey; items: string[] }> = [
    { key: "suggestions" as const, items: validation?.suggestions ?? [] },
    { key: "accuracyIssues" as const, items: validation?.accuracyIssues ?? [] },
    { key: "qualityIssues" as const, items: validation?.qualityIssues ?? [] },
    { key: "cringeFlags" as const, items: validation?.cringeFlags ?? [] },
    { key: "strengths" as const, items: judge?.strengths ?? [] },
    { key: "weaknesses" as const, items: judge?.weaknesses ?? [] },
    { key: "deductions" as const, items: judge?.deductions ?? [] },
  ].filter((group) => group.items.length > 0);
  if (feedback.length === 0) return null;

  return (
    <section className="panel" aria-labelledby={`feedback-${id}`}>
      <h3 id={`feedback-${id}`}>{t("feedback")}</h3>
      <div className="feedback-grid">
        {feedback.map((group) => (
          <div key={group.key}>
            <h4>{t(group.key)}</h4>
            <ul className="bullets">
              {group.items.map((item, index) => (
                <li key={index}>{item}</li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
}
