import type { GenerationDetail } from "@studio/shared";
import { useTranslations } from "next-intl";
import { CopyButton } from "./CopyButton";
import { FeedbackPanel, ScoresPanel } from "./PostReview";

/**
 * Everything a run produced. Renders only the parts that exist, so it also works mid-run.
 * With `showPost={false}` (the run details page, where the versions panel shows the post and
 * its scores) only the research and warnings are left.
 */
export function GenerationResult({
  generation: run,
  showPost = true,
}: {
  generation: GenerationDetail;
  showPost?: boolean;
}) {
  const t = useTranslations("result");
  const tSteps = useTranslations("steps");
  const tIssues = useTranslations("issues");

  const insights = run.research?.insights;
  const factsUsed = run.post?.factsUsed ?? [];

  return (
    <div className="stack result">
      {run.failure && (
        <div className="notice notice-error" role="alert">
          <p className="notice-title">
            {run.failure.step
              ? t("failureAtStep", { step: tSteps(`${run.failure.step}.name`) })
              : t("failureUnknownStep")}
          </p>
          <p>{tIssues(run.failure.code)}</p>
          {run.failure.detail && (
            <details>
              <summary>{t("technicalDetail")}</summary>
              <code className="detail-code">{run.failure.detail}</code>
            </details>
          )}
        </div>
      )}

      {showPost && run.post && (
        <section className="panel" aria-labelledby={`post-${run.id}`}>
          <div className="panel-head">
            <h3 id={`post-${run.id}`}>{t("post")}</h3>
            <span className="muted small">{t("words", { count: run.post.wordCount })}</span>
            <CopyButton text={run.post.content} />
          </div>
          <div className="post-body">{run.post.content}</div>
        </section>
      )}

      {showPost && (
        <>
          <ScoresPanel
            id={run.id}
            validation={run.validation}
            judge={run.judge}
            validatorScore={run.validatorScore}
            judgeScore={run.judgeScore}
          />
          <FeedbackPanel id={run.id} validation={run.validation} judge={run.judge} />
        </>
      )}

      {run.research && (
        <section className="panel" aria-labelledby={`research-${run.id}`}>
          <h3 id={`research-${run.id}`}>{t("research")}</h3>
          <div className="feedback-grid">
            {insights && insights.keyFacts.length > 0 && (
              <div>
                <h4>{t("keyFacts")}</h4>
                <ul className="bullets">
                  {insights.keyFacts.map((fact, index) => (
                    <li key={index}>{fact}</li>
                  ))}
                </ul>
              </div>
            )}
            {insights && insights.trendingAngles.length > 0 && (
              <div>
                <h4>{t("trendingAngles")}</h4>
                <ul className="bullets">
                  {insights.trendingAngles.map((angle, index) => (
                    <li key={index}>{angle}</li>
                  ))}
                </ul>
              </div>
            )}
            {factsUsed.length > 0 && (
              <div>
                <h4>{t("factsUsed")}</h4>
                <ul className="bullets">
                  {factsUsed.map((fact, index) => (
                    <li key={index}>{fact}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
          {run.research.sources.length > 0 && (
            <>
              <h4>{t("sources")}</h4>
              <ol className="sources">
                {run.research.sources.map((source, index) => (
                  <li key={`${source.url}-${index}`}>
                    <a href={source.url} target="_blank" rel="noopener noreferrer">
                      {source.title || source.url}
                    </a>
                  </li>
                ))}
              </ol>
            </>
          )}
          {run.research.queries.length > 0 && (
            <p className="muted small">
              {t("queries")}: {run.research.queries.join(" · ")}
            </p>
          )}
        </section>
      )}

      {run.issues.length > 0 && (
        <section className="panel" aria-labelledby={`warnings-${run.id}`}>
          <h3 id={`warnings-${run.id}`}>{t("warnings")}</h3>
          <ul className="issues">
            {run.issues.map((issue, index) => (
              <li key={index}>
                <span className="issue-step">{tSteps(`${issue.step}.name`)}</span> {tIssues(issue.code)}
                {issue.detail && <code className="detail-code">{issue.detail}</code>}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
