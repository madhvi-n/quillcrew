import type { User } from "next-auth";
import { useTranslations } from "next-intl";
import { SIGN_IN_PATH, signOut } from "@/auth";

/** The signed-in user's avatar and name, and a sign-out button (a server action). */
export function UserMenu({ user }: { user: User }) {
  const t = useTranslations("account");
  const name = user.name ?? user.email ?? "";
  return (
    <div className="user-menu">
      {user.image ? (
        // Provider avatars (GitHub, Google) are tiny; next/image would need their hosts allowlisted.
        // eslint-disable-next-line @next/next/no-img-element
        <img className="avatar" src={user.image} alt="" width={28} height={28} referrerPolicy="no-referrer" />
      ) : (
        <span className="avatar avatar-initial" aria-hidden="true">
          {name.slice(0, 1).toUpperCase()}
        </span>
      )}
      <span className="user-name" title={user.email ? t("signedInAs", { email: user.email }) : undefined}>
        {name}
      </span>
      <form
        action={async () => {
          "use server";
          await signOut({ redirectTo: SIGN_IN_PATH });
        }}
      >
        <button className="btn btn-small" type="submit">
          {t("signOut")}
        </button>
      </form>
    </div>
  );
}
