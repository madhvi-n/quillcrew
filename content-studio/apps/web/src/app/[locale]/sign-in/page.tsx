import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { auth, signIn } from "@/auth";
import { PageHeader } from "@/components/PageHeader";
import { getConfig, type AuthProviderId } from "@/lib/config";
import { firstParam, type SearchParams } from "@/lib/params";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("signIn");
  return { title: t("title") };
}

/** Auth.js error codes that mean "this account may not sign in" (allowlist, missing email). */
const ACCESS_DENIED = new Set(["AccessDenied", "Verification"]);

/** Only same-site paths (already locale-prefixed by the proxy), so this can't be an open redirect. */
function safeCallback(value: string | undefined): string {
  return value && value.startsWith("/") && !value.startsWith("//") && !value.startsWith("/\\")
    ? value
    : "/generate";
}

export default async function SignInPage({ searchParams }: { searchParams: SearchParams }) {
  const t = await getTranslations("signIn");
  const params = await searchParams;
  const callbackUrl = safeCallback(firstParam(params.callbackUrl));
  const error = firstParam(params.error);

  if (await auth()) redirect(callbackUrl);

  const providers = getConfig().auth.providers.map((provider) => provider.id);
  const label = (id: AuthProviderId) => t(`providers.${id}`);

  return (
    <div className="sign-in">
      <section className="card stack" aria-labelledby="sign-in-title">
        <PageHeader title={t("title")} subtitle={t("subtitle")} />
        {error && (
          <p className="notice notice-error" role="alert">
            {ACCESS_DENIED.has(error) ? t("accessDenied") : t("failed")}
          </p>
        )}
        <div className="stack-sm">
          {providers.map((id) => (
            <form
              key={id}
              action={async () => {
                "use server";
                await signIn(id, { redirectTo: callbackUrl });
              }}
            >
              <button className="btn btn-primary sign-in-button" type="submit">
                {t("continueWith", { provider: label(id) })}
              </button>
            </form>
          ))}
        </div>
        <p className="small muted">{t("privacy")}</p>
      </section>
    </div>
  );
}
