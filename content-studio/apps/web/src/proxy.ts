import { NextResponse, type NextFetchEvent, type NextRequest } from "next/server";
import createMiddleware from "next-intl/middleware";
import { auth, SIGN_IN_PATH } from "./auth";
import { routing } from "./i18n/routing";
import { isSharedPagePath } from "./lib/share";

/** Picks the locale (URL prefix, cookie, then Accept-Language) and redirects bare paths to it. */
const intl = createMiddleware(routing);

/** Pages a signed-out visitor may open (without the locale prefix): sign-in and share links. */
const PUBLIC_PATHS = new Set([SIGN_IN_PATH]);
const isPublicPath = (path: string) => PUBLIC_PATHS.has(path) || isSharedPagePath(path);

/** Splits `/fr/history` into the locale prefix and the page path. */
function splitLocale(pathname: string): { prefix: string; path: string } {
  const [, first = "", ...rest] = pathname.split("/");
  if ((routing.locales as readonly string[]).includes(first)) {
    return { prefix: `/${first}`, path: `/${rest.join("/")}` };
  }
  return { prefix: "", path: pathname };
}

/**
 * Auth first, then locale routing: a signed-out visitor to any page except
 * sign-in and share links (/s/<token>) is sent to sign-in, with `callbackUrl`
 * pointing back to the page.
 * Auth.js's own routes (/api/auth/*) and static files never reach this.
 */
const withAuth = auth((request) => {
  const { pathname, search } = request.nextUrl;
  const { prefix, path } = splitLocale(pathname);
  if (!request.auth && !isPublicPath(path)) {
    const signIn = new URL(`${prefix}${SIGN_IN_PATH}`, request.nextUrl.origin);
    signIn.searchParams.set("callbackUrl", `${pathname}${search}`);
    return NextResponse.redirect(signIn);
  }
  return intl(request);
});

/** What auth(handler) really returns as a proxy; next-auth types it as a route handler. */
type AuthProxy = (request: NextRequest, event: NextFetchEvent) => Promise<Response>;

// With a lazily built config (see auth.ts), auth(handler) resolves to the handler
// asynchronously, so Next needs a plain function that awaits it.
export default async function proxy(request: NextRequest, event: NextFetchEvent) {
  const handler = (await withAuth) as unknown as AuthProxy;
  return handler(request, event);
}

export const config = {
  // Everything except API routes (Auth.js, session tokens), Next internals and files with an extension.
  matcher: "/((?!api|_next|_vercel|.*\\..*).*)",
};
