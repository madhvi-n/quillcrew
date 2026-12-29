"use client";

import type { ClientErrorCode, PostShare, PostSuggestion } from "@studio/shared";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { getPathname, useRouter } from "@/i18n/navigation";
import { createShare, revokeShare, setSuggestionResolved } from "@/lib/api/browser";
import { ApiError } from "@/lib/api/http";
import { sharedPagePath } from "@/lib/share";
import { UI } from "@/lib/ui";
import { CopyButton } from "./CopyButton";

interface SharePanelProps {
  apiUrl: string;
  runId: string;
  shares: PostShare[];
  suggestions: PostSuggestion[];
  /** Prefills "Improve with feedback" with a suggestion's text. */
  onUseFeedback: (text: string) => void;
}

/**
 * The owner's side of a share link: create one (the URL is shown once, since only a hash
 * of its token is stored), revoke it, and work through the suggestions it collected.
 */
export function SharePanel({ apiUrl, runId, shares, suggestions, onUseFeedback }: SharePanelProps) {
  const t = useTranslations("share");
  const tCommon = useTranslations("common");
  const tErrors = useTranslations("errors");
  const format = useFormatter();
  const locale = useLocale();
  const router = useRouter();
  const [created, setCreated] = useState<{ id: string; url: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<ClientErrorCode | null>(null);
  const [, startTransition] = useTransition();

  const active = shares.find((share) => !share.revokedAt) ?? null;
  const shownUrl = created && created.id === active?.id ? created.url : null;
  const open = suggestions.filter((suggestion) => !suggestion.resolvedAt).length;

  const perform = (key: string, action: () => Promise<void>) => {
    setError(null);
    setBusy(key);
    startTransition(async () => {
      try {
        await action();
        router.refresh();
      } catch (caught) {
        setError(caught instanceof ApiError ? caught.code : "INTERNAL_ERROR");
      } finally {
        setBusy(null);
      }
    });
  };

  const create = () =>
    perform("create", async () => {
      const share = await createShare(apiUrl, runId);
      const path = getPathname({ href: sharedPagePath(share.token), locale });
      setCreated({ id: share.id, url: new URL(path, window.location.origin).toString() });
    });

  const revoke = (shareId: string) =>
    perform("revoke", async () => {
      await revokeShare(apiUrl, runId, shareId);
      setCreated(null);
    });

  const toggleResolved = (suggestion: PostSuggestion) =>
    perform(suggestion.id, async () => {
      await setSuggestionResolved(apiUrl, runId, suggestion.id, !suggestion.resolvedAt);
    });

  return (
    <section className="card stack" aria-labelledby="share-title">
      <header className="page-header">
        <h2 id="share-title">{t("title")}</h2>
        <p className="muted small">{t("subtitle")}</p>
      </header>

      {shownUrl ? (
        <div className="field">
          <label htmlFor="share-url">{t("linkLabel")}</label>
          <div className="share-url">
            <input
              id="share-url"
              type="url"
              readOnly
              value={shownUrl}
              onFocus={(event) => event.currentTarget.select()}
              aria-describedby="share-url-hint"
            />
            <CopyButton text={shownUrl} label={tCommon("copyLink")} />
          </div>
          <p id="share-url-hint" className="hint">
            {t("onceHint")}
          </p>
        </div>
      ) : (
        <p className="muted">
          {active
            ? t("active", { date: format.dateTime(new Date(active.createdAt), UI.dateTimeFormat) })
            : t("none")}
        </p>
      )}

      <div className="button-row">
        <button type="button" className="btn btn-primary" onClick={create} disabled={busy !== null}>
          {busy === "create" ? t("creating") : active ? t("replace") : t("create")}
        </button>
        {active && (
          <button type="button" className="btn" onClick={() => revoke(active.id)} disabled={busy !== null}>
            {busy === "revoke" ? t("revoking") : t("revoke")}
          </button>
        )}
      </div>
      {active && !shownUrl && <p className="hint">{t("replaceHint")}</p>}
      {error && (
        <p className="notice notice-error" role="alert">
          {tErrors(error)}
        </p>
      )}

      <div className="section-head">
        <h3 id="suggestions-title">{t("suggestions")}</h3>
        {suggestions.length > 0 && <span className="muted small">{t("suggestionsCount", { open })}</span>}
      </div>
      {suggestions.length === 0 ? (
        <p className="notice notice-empty">{t("suggestionsEmpty")}</p>
      ) : (
        <ul className="suggestion-list" aria-labelledby="suggestions-title">
          {suggestions.map((suggestion) => (
            <li
              key={suggestion.id}
              className="suggestion"
              data-resolved={suggestion.resolvedAt ? "" : undefined}
            >
              <p className="meta-list">
                <strong>{suggestion.authorName ?? t("anonymous")}</strong>
                <span>{format.dateTime(new Date(suggestion.createdAt), UI.dateTimeFormat)}</span>
                {suggestion.versionNumber !== null && (
                  <span>{t("onVersion", { number: suggestion.versionNumber })}</span>
                )}
                {suggestion.resolvedAt && <span className="badge">{t("resolved")}</span>}
              </p>
              <p className="suggestion-body">{suggestion.body}</p>
              <div className="button-row">
                <button
                  type="button"
                  className="btn btn-small"
                  onClick={() => onUseFeedback(suggestion.body)}
                >
                  {t("useAsFeedback")}
                </button>
                <button
                  type="button"
                  className="btn btn-small"
                  onClick={() => toggleResolved(suggestion)}
                  disabled={busy !== null}
                >
                  {suggestion.resolvedAt ? t("reopen") : t("resolve")}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
