"use client";

import { useTranslations } from "next-intl";
import { startTransition, useEffect, useRef } from "react";
import { useApiStatus } from "@/components/ApiStatus";
import { useRouter } from "@/i18n/navigation";

export default function ErrorBoundary({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const t = useTranslations();
  const router = useRouter();
  const { state } = useApiStatus();
  const sawApiDown = useRef(state !== "up");

  const retry = () =>
    startTransition(() => {
      router.refresh();
      reset();
    });

  // If the error happened while the API was asleep, retry by itself once it is up.
  useEffect(() => {
    if (state !== "up") sawApiDown.current = true;
    else if (sawApiDown.current) {
      sawApiDown.current = false;
      retry();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- retry only when the API comes up
  }, [state]);

  if (state === "checking" || state === "waking") {
    return (
      <div className="notice stack" role="status" aria-live="polite">
        <p className="notice-title">{t("apiStatus.wakingTitle")}</p>
        <p>{t("apiStatus.errorWhileWaking")}</p>
      </div>
    );
  }
  return (
    <div className="notice notice-error stack" role="alert">
      <p className="notice-title">{t("errors.title")}</p>
      <p>{t("errors.INTERNAL_ERROR")}</p>
      <div>
        <button type="button" className="btn" onClick={retry}>
          {t("common.retry")}
        </button>
      </div>
    </div>
  );
}
