"use client";

import { joinUrl } from "@studio/shared";
import { useTranslations } from "next-intl";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "@/i18n/navigation";

/**
 * The API runs on a free host that sleeps after 15 minutes without traffic and takes up to a
 * minute to wake. Every page pings /health on load: if it doesn't answer quickly, a banner explains
 * the wait, and once the API is up the page re-renders so data that failed to load appears.
 */
export type ApiState = "checking" | "waking" | "up" | "down";

/** Show the banner if /health hasn't answered within this long. */
const WAKING_AFTER_MS = 1_500;
/** Give up on one health check after this long (a cold start can take over a minute). */
const CHECK_TIMEOUT_MS = 100_000;
const RETRY_AFTER_MS = 5_000;
/** Stop retrying after this long and report the API as down. */
const GIVE_UP_AFTER_MS = 180_000;

interface ApiStatus {
  state: ApiState;
  /** Check again now (e.g. from a "Try again" button). */
  recheck: () => void;
}

const ApiStatusContext = createContext<ApiStatus>({ state: "up", recheck: () => {} });

export const useApiStatus = () => useContext(ApiStatusContext);

export function ApiStatusProvider({ apiUrl, children }: { apiUrl: string; children: ReactNode }) {
  const router = useRouter();
  const [state, setState] = useState<ApiState>("checking");
  const [attempt, setAttempt] = useState(0);
  const wasDown = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    const started = Date.now();
    let retry: ReturnType<typeof setTimeout> | undefined;
    const waking = setTimeout(() => {
      wasDown.current = true;
      setState("waking");
    }, WAKING_AFTER_MS);

    const check = async (): Promise<void> => {
      try {
        const response = await fetch(joinUrl(apiUrl, "/health"), {
          cache: "no-store",
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(CHECK_TIMEOUT_MS)]),
        });
        if (response.ok) {
          clearTimeout(waking);
          setState("up");
          // Data on this page may have failed to load while the API was asleep.
          if (wasDown.current) router.refresh();
          wasDown.current = false;
          return;
        }
      } catch {
        if (controller.signal.aborted) return;
      }
      wasDown.current = true;
      if (Date.now() - started > GIVE_UP_AFTER_MS) {
        clearTimeout(waking);
        setState("down");
        return;
      }
      setState("waking");
      retry = setTimeout(() => void check(), RETRY_AFTER_MS);
    };
    void check();

    return () => {
      controller.abort();
      clearTimeout(waking);
      clearTimeout(retry);
    };
  }, [apiUrl, attempt, router]);

  const recheck = useCallback(() => {
    setState("checking");
    setAttempt((n) => n + 1);
  }, []);

  return <ApiStatusContext.Provider value={{ state, recheck }}>{children}</ApiStatusContext.Provider>;
}

export function ApiStatusBanner() {
  const t = useTranslations("apiStatus");
  const { state, recheck } = useApiStatus();
  if (state === "waking") {
    return (
      <div className="api-banner" role="status" aria-live="polite">
        <span className="api-banner-dot" aria-hidden="true" />
        <span>
          <strong>{t("wakingTitle")}</strong> {t("wakingBody")}
        </span>
      </div>
    );
  }
  if (state === "down") {
    return (
      <div className="api-banner api-banner-down" role="alert">
        <span>
          <strong>{t("downTitle")}</strong> {t("downBody")}
        </span>
        <button type="button" className="btn" onClick={recheck}>
          {t("retry")}
        </button>
      </div>
    );
  }
  return null;
}
