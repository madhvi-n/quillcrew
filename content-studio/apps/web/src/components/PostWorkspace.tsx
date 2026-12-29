"use client";

import {
  POST_LIMITS,
  SCORE_MAX,
  isTerminalStatus,
  type ClientErrorCode,
  type PostShare,
  type PostSuggestion,
  type PostVersion,
} from "@studio/shared";
import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useRef, useState, useTransition, type FormEvent } from "react";
import { useRouter } from "@/i18n/navigation";
import { createVersion, improveVersion } from "@/lib/api/browser";
import { ApiError } from "@/lib/api/http";
import { POST_MAX_LENGTH, linkedInComposerUrl } from "@/lib/share";
import { UI } from "@/lib/ui";
import { CopyButton } from "./CopyButton";
import { FeedbackPanel, ScoresPanel } from "./PostReview";
import { SharePanel } from "./SharePanel";
import { StatusBadge } from "./StatusBadge";

/** While an improvement is queued or running, re-render from the server this often. */
const POLL_MS = 3_000;

type Mode = "view" | "edit" | "improve";

interface PostWorkspaceProps {
  apiUrl: string;
  runId: string;
  /** Newest first, as the API returns them. */
  versions: PostVersion[];
  shares: PostShare[];
  suggestions: PostSuggestion[];
}

/**
 * A successful run's post and its versions: pick a version, edit it, have the writer improve
 * it from feedback, open it in LinkedIn's composer, or share it for suggestions.
 */
export function PostWorkspace({ apiUrl, runId, versions, shares, suggestions }: PostWorkspaceProps) {
  const t = useTranslations("versions");
  const tErrors = useTranslations("errors");
  const tIssues = useTranslations("issues");
  const format = useFormatter();
  const router = useRouter();
  const [chosenId, setChosenId] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>("view");
  const [draft, setDraft] = useState("");
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState<ClientErrorCode | null>(null);
  const [pending, startTransition] = useTransition();
  const feedbackRef = useRef<HTMLTextAreaElement>(null);

  const latest = versions.find((version) => version.status === "SUCCEEDED" && version.content !== null);
  // The latest successful version unless the author picked another one.
  const selected = versions.find((version) => version.id === chosenId) ?? latest ?? versions[0];
  const anyPending = versions.some((version) => !isTerminalStatus(version.status));

  useEffect(() => {
    if (!anyPending) return;
    const timer = setInterval(() => router.refresh(), POLL_MS);
    return () => clearInterval(timer);
  }, [anyPending, router]);

  useEffect(() => {
    if (mode === "improve") feedbackRef.current?.focus();
  }, [mode]);

  if (!selected) return null;

  const numberOf = (id: string | null) => versions.find((version) => version.id === id)?.number ?? null;
  const score = (value: number | null) =>
    value === null ? t("notScored") : `${format.number(value, UI.scoreFormat)}/${format.number(SCORE_MAX)}`;
  const content = selected.content;
  const tooLong = content !== null && content.length > POST_MAX_LENGTH;
  const canChange = selected.status === "SUCCEEDED" && content !== null;
  const basedOn = numberOf(selected.basedOnVersionId);

  const select = (id: string) => {
    setChosenId(id);
    setMode("view");
    setError(null);
  };

  const run = (action: () => Promise<PostVersion>) => {
    setError(null);
    startTransition(async () => {
      try {
        const created = await action();
        setChosenId(created.id);
        setMode("view");
        router.refresh();
      } catch (caught) {
        setError(caught instanceof ApiError ? caught.code : "INTERNAL_ERROR");
      }
    });
  };

  const saveEdit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    run(() => createVersion(apiUrl, runId, { content: draft, basedOnVersionId: selected.id }));
  };

  const submitImprove = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    run(async () => {
      const created = await improveVersion(apiUrl, runId, selected.id, feedback);
      setFeedback("");
      return created;
    });
  };

  /** "Use as feedback" on a suggestion: prefill Improve, on a version that can be improved. */
  const applySuggestion = (text: string) => {
    if (!canChange && latest) setChosenId(latest.id);
    setFeedback(text.slice(0, POST_LIMITS.feedbackMaxLength));
    setError(null);
    setMode("improve");
    feedbackRef.current?.focus();
  };

  const draftInvalid = draft.trim() === "" || draft.length > POST_MAX_LENGTH;

  return (
    <div className="stack">
      <section className="card stack" aria-labelledby="versions-title">
        <header className="page-header">
          <h2 id="versions-title">{t("title")}</h2>
          <p className="muted small">{t("subtitle")}</p>
        </header>
        <div className="workspace">
          <nav aria-label={t("listLabel")}>
            <ol className="version-list">
              {versions.map((version) => {
                const active = version.id === selected.id;
                return (
                  <li key={version.id}>
                    <button
                      type="button"
                      className="version-item"
                      aria-pressed={active}
                      onClick={() => select(version.id)}
                    >
                      <span className="version-title">
                        <strong>{t("short", { number: version.number })}</strong>{" "}
                        {t(`sources.${version.source}`)}
                        {!isTerminalStatus(version.status) ? (
                          <span className="spinner" aria-hidden="true" />
                        ) : (
                          version.status === "FAILED" && <StatusBadge status={version.status} />
                        )}
                      </span>
                      <span className="muted small">
                        {isTerminalStatus(version.status)
                          ? t("scores", {
                              validator: score(version.validatorScore),
                              judge: score(version.judgeScore),
                            })
                          : t("pending")}
                      </span>
                      <span className="muted small">
                        {format.dateTime(new Date(version.createdAt), UI.dateTimeFormat)}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>
          </nav>

          <section className="stack" aria-labelledby="version-title" aria-busy={pending || undefined}>
            <div className="panel-head">
              <h3 id="version-title">
                {t("label", { number: selected.number })} · {t(`sources.${selected.source}`)}
              </h3>
              <StatusBadge status={selected.status} />
            </div>
            <ul className="meta-list">
              <li>
                {t("created", { date: format.dateTime(new Date(selected.createdAt), UI.dateTimeFormat) })}
              </li>
              {basedOn !== null && <li>{t("basedOn", { number: basedOn })}</li>}
              {selected.feedback && <li>{t("feedbackUsed", { feedback: selected.feedback })}</li>}
            </ul>

            {!isTerminalStatus(selected.status) && (
              <p className="notice" role="status">
                <span className="spinner" aria-hidden="true" /> {t("pendingNotice")}
              </p>
            )}
            {selected.status === "FAILED" && selected.failure && (
              <div className="notice notice-error" role="alert">
                <p className="notice-title">{t("failedTitle")}</p>
                <p>{tIssues(selected.failure.code)}</p>
                {selected.failure.detail && <code className="detail-code">{selected.failure.detail}</code>}
              </div>
            )}

            {content !== null && mode === "edit" ? (
              <form className="stack" onSubmit={saveEdit}>
                <div className="field">
                  <label htmlFor="version-draft">{t("editLabel", { number: selected.number })}</label>
                  <textarea
                    id="version-draft"
                    rows={14}
                    value={draft}
                    onChange={(event) => setDraft(event.target.value)}
                    aria-describedby="version-draft-count"
                    aria-invalid={draft.length > POST_MAX_LENGTH || undefined}
                  />
                  <p
                    id="version-draft-count"
                    className={draft.length > POST_MAX_LENGTH ? "hint hint-error" : "hint"}
                  >
                    {t("characters", { count: draft.length, max: POST_MAX_LENGTH })}
                  </p>
                </div>
                <div className="button-row">
                  <button type="submit" className="btn btn-primary" disabled={pending || draftInvalid}>
                    {pending ? t("saving") : t("save")}
                  </button>
                  <button type="button" className="btn" onClick={() => setMode("view")} disabled={pending}>
                    {t("cancel")}
                  </button>
                </div>
              </form>
            ) : (
              content !== null && (
                <>
                  <div className="post-body">{content}</div>
                  <p className={tooLong ? "hint hint-error" : "hint"} id="version-length">
                    {tooLong
                      ? t("tooLong", { count: content.length, max: POST_MAX_LENGTH })
                      : t("characters", { count: content.length, max: POST_MAX_LENGTH })}
                  </p>
                  <div
                    className="button-row"
                    role="group"
                    aria-label={t("actions", { number: selected.number })}
                  >
                    <CopyButton text={content} />
                    {tooLong ? (
                      <button
                        type="button"
                        className="btn btn-small"
                        disabled
                        aria-describedby="version-length"
                      >
                        {t("openInLinkedIn")}
                      </button>
                    ) : (
                      <a
                        className="btn btn-small"
                        href={linkedInComposerUrl(content)}
                        target="_blank"
                        rel="noopener noreferrer"
                        title={t("openInLinkedInHint")}
                      >
                        {t("openInLinkedIn")}
                      </a>
                    )}
                    {canChange && (
                      <>
                        <button
                          type="button"
                          className="btn btn-small"
                          onClick={() => {
                            setDraft(content);
                            setError(null);
                            setMode("edit");
                          }}
                        >
                          {t("edit")}
                        </button>
                        <button
                          type="button"
                          className="btn btn-small"
                          aria-expanded={mode === "improve"}
                          aria-controls="improve-form"
                          onClick={() => {
                            setError(null);
                            setMode(mode === "improve" ? "view" : "improve");
                          }}
                        >
                          {t("improve")}
                        </button>
                      </>
                    )}
                  </div>
                  <p className="muted small">{t("openInLinkedInHint")}</p>
                </>
              )
            )}

            {canChange && mode === "improve" && (
              <form id="improve-form" className="stack" onSubmit={submitImprove}>
                <div className="field">
                  <label htmlFor="improve-feedback">{t("improveLabel")}</label>
                  <textarea
                    id="improve-feedback"
                    ref={feedbackRef}
                    rows={4}
                    maxLength={POST_LIMITS.feedbackMaxLength}
                    value={feedback}
                    onChange={(event) => setFeedback(event.target.value)}
                    placeholder={t("improvePlaceholder")}
                    aria-describedby="improve-hint"
                  />
                  <p id="improve-hint" className="hint">
                    {t("improveHint", { number: selected.number, max: POST_LIMITS.feedbackMaxLength })}
                  </p>
                </div>
                <div className="button-row">
                  <button
                    type="submit"
                    className="btn btn-primary"
                    disabled={pending || feedback.trim() === ""}
                  >
                    {pending ? t("improveSubmitting") : t("improveSubmit")}
                  </button>
                  <button type="button" className="btn" onClick={() => setMode("view")} disabled={pending}>
                    {t("cancel")}
                  </button>
                </div>
              </form>
            )}

            {error && (
              <p className="notice notice-error" role="alert">
                {tErrors(error)}
              </p>
            )}

            {selected.status === "SUCCEEDED" && selected.source === "EDITED" && (
              <p className="muted small">{t("unscored")}</p>
            )}
            <ScoresPanel
              id={selected.id}
              validation={selected.validation}
              judge={selected.judge}
              validatorScore={selected.validatorScore}
              judgeScore={selected.judgeScore}
            />
            <FeedbackPanel id={selected.id} validation={selected.validation} judge={selected.judge} />
          </section>
        </div>
      </section>

      <SharePanel
        apiUrl={apiUrl}
        runId={runId}
        shares={shares}
        suggestions={suggestions}
        onUseFeedback={applySuggestion}
      />
    </div>
  );
}
