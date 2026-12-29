"use client";

import { API_UNREACHABLE, POST_LIMITS, type ClientErrorCode } from "@studio/shared";
import { useTranslations } from "next-intl";
import { useState, useTransition, type FormEvent } from "react";
import { submitSuggestion } from "@/lib/api/browser";
import { ApiError } from "@/lib/api/http";

/** The share-link page's form. Posts straight from the browser to the public API; no sign-in. */
export function SuggestionForm({ apiUrl, token }: { apiUrl: string; token: string }) {
  const t = useTranslations("shared");
  const tErrors = useTranslations("errors");
  const [pending, startTransition] = useTransition();
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<ClientErrorCode | null>(null);

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const authorName = String(data.get("authorName") ?? "").trim();
    setError(null);
    startTransition(async () => {
      try {
        await submitSuggestion(apiUrl, token, {
          body: String(data.get("body") ?? ""),
          ...(authorName ? { authorName } : {}),
        });
        form.reset();
        setSent(true);
      } catch (caught) {
        setError(caught instanceof ApiError ? caught.code : API_UNREACHABLE);
      }
    });
  }

  if (sent) {
    return (
      <div className="stack">
        <p className="notice" role="status">
          {t("thanks")}
        </p>
        <div>
          <button type="button" className="btn" onClick={() => setSent(false)}>
            {t("another")}
          </button>
        </div>
      </div>
    );
  }

  return (
    <form className="stack" onSubmit={onSubmit}>
      <div className="field">
        <label htmlFor="suggestion-name">{t("name")}</label>
        <input
          id="suggestion-name"
          name="authorName"
          type="text"
          autoComplete="name"
          maxLength={POST_LIMITS.authorNameMaxLength}
        />
      </div>
      <div className="field">
        <label htmlFor="suggestion-body">{t("body")}</label>
        <textarea
          id="suggestion-body"
          name="body"
          required
          rows={5}
          maxLength={POST_LIMITS.suggestionMaxLength}
          placeholder={t("bodyPlaceholder")}
          aria-describedby="suggestion-hint"
        />
        <p id="suggestion-hint" className="hint">
          {t("bodyHint", { max: POST_LIMITS.suggestionMaxLength })}
        </p>
      </div>
      {error && (
        <p className="notice notice-error" role="alert">
          {error === "RATE_LIMITED" ? t("rateLimited") : tErrors(error)}
        </p>
      )}
      <div>
        <button type="submit" className="btn btn-primary" disabled={pending}>
          {pending ? t("submitting") : t("submit")}
        </button>
      </div>
    </form>
  );
}
