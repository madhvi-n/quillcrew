"use client";

import type { ClientErrorCode } from "@studio/shared";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { useRouter } from "@/i18n/navigation";
import { retryGeneration } from "@/lib/api/browser";
import { ApiError } from "@/lib/api/http";

/** Shown on a failed run: starts a new run with the same inputs and opens it live on Generate. */
export function RetryRunButton({ apiUrl, runId }: { apiUrl: string; runId: string }) {
  const t = useTranslations();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<ClientErrorCode | null>(null);

  const runAgain = () => {
    setError(null);
    startTransition(async () => {
      try {
        const created = await retryGeneration(apiUrl, runId);
        router.push({ pathname: "/generate", query: { run: created.id } });
      } catch (caught) {
        setError(caught instanceof ApiError ? caught.code : "INTERNAL_ERROR");
      }
    });
  };

  return (
    <div className="notice notice-error stack" role="region" aria-label={t("detail.retryTitle")}>
      <p className="notice-title">{t("detail.retryTitle")}</p>
      <p>{t("detail.retryBody")}</p>
      <div>
        <button type="button" className="btn btn-primary" onClick={runAgain} disabled={pending}>
          {pending ? t("detail.retryStarting") : t("detail.retryButton")}
        </button>
      </div>
      {error && <p role="alert">{t(`errors.${error}`)}</p>}
    </div>
  );
}
