import { POST_TYPES, SHARE_TOKEN_PATTERN, TONES, isOneOf } from "@studio/shared";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { ErrorNotice } from "@/components/Notice";
import { PageHeader } from "@/components/PageHeader";
import { SuggestionForm } from "@/components/SuggestionForm";
import { attempt } from "@/lib/api/http";
import { publicApi } from "@/lib/api/server";
import { getConfig } from "@/lib/config";

interface SharedPageProps {
  params: Promise<{ locale: string; token: string }>;
}

/** Share links are private by intent: never indexed, and the token never leaks in a Referer header. */
export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("shared");
  return { title: t("title"), robots: { index: false, follow: false }, referrer: "no-referrer" };
}

/**
 * A draft shared for feedback (/s/<token>). Open to anyone with the link, signed in or not
 * (see proxy.ts): it shows the latest version read-only and takes suggestions.
 */
export default async function SharedPostPage({ params }: SharedPageProps) {
  const tRoot = await getTranslations();
  const t = await getTranslations("shared");
  const { token } = await params;
  const result = SHARE_TOKEN_PATTERN.test(token) ? await attempt(publicApi.sharedPost(token)) : null;

  if (!result || (!result.ok && result.error.code === "NOT_FOUND")) {
    return (
      <div className="shared-page">
        <PageHeader title={t("unavailableTitle")} subtitle={t("unavailable")} />
      </div>
    );
  }
  if (!result.ok) return <ErrorNotice code={result.error.code} />;
  const shared = result.data;
  // Same labels as the rest of the app; free-text values (imported CLI runs) are shown as typed.
  const tone = isOneOf(TONES, shared.tone) ? tRoot(`tones.${shared.tone}`) : shared.tone;
  const postType = isOneOf(POST_TYPES, shared.postType)
    ? tRoot(`postTypes.${shared.postType}`)
    : shared.postType;

  return (
    <div className="shared-page stack-lg">
      <PageHeader eyebrow={t("eyebrow")} title={shared.topic} subtitle={t("intro")} />
      <article className="card stack" aria-labelledby="shared-post-title">
        <div className="panel-head">
          <h2 id="shared-post-title">
            {shared.version ? t("version", { number: shared.version.number }) : t("eyebrow")}
          </h2>
          <ul className="chips">
            <li className="chip" title={tRoot("detail.tone")}>
              {tone}
            </li>
            <li className="chip" title={tRoot("detail.postType")}>
              {postType}
            </li>
          </ul>
        </div>
        {shared.version ? (
          <div className="post-body">{shared.version.content}</div>
        ) : (
          <p className="notice notice-empty">{t("noPost")}</p>
        )}
      </article>
      <section className="card stack" aria-labelledby="suggest-title">
        <h2 id="suggest-title">{t("title")}</h2>
        <SuggestionForm apiUrl={getConfig().publicApiUrl} token={token} />
      </section>
    </div>
  );
}
