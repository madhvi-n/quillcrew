import type { User } from "next-auth";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { Link } from "@/i18n/navigation";
import { ApiStatusBanner } from "./ApiStatus";
import { NavLinks } from "./NavLinks";
import { SignedInChrome } from "./SignedInChrome";
import { UserMenu } from "./UserMenu";

/**
 * `user` is null on the sign-in page and for signed-out visitors to a share link (/s/<token>);
 * every other page requires a session (see proxy.ts).
 */
export function AppShell({ children, user }: { children: ReactNode; user: User | null }) {
  const t = useTranslations();
  const links = [
    { href: "/generate", label: t("nav.generate") },
    { href: "/history", label: t("nav.history") },
    { href: "/insights", label: t("nav.insights") },
    { href: "/prompts", label: t("nav.prompts") },
  ];
  return (
    <>
      <a className="skip-link" href="#main">
        {t("nav.skipToContent")}
      </a>
      <header className="topbar">
        <div className="topbar-inner">
          <Link href="/generate" className="brand">
            <span className="brand-mark" aria-hidden="true" />
            {t("meta.title")}
          </Link>
          {user && (
            <SignedInChrome>
              <NavLinks links={links} label={t("nav.label")} />
              <UserMenu user={user} />
            </SignedInChrome>
          )}
        </div>
      </header>
      <main id="main" className="main" tabIndex={-1}>
        <ApiStatusBanner />
        {children}
      </main>
    </>
  );
}
