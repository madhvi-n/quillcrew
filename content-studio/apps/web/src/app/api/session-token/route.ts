import type { ApiErrorBody, ApiSuccess } from "@studio/shared";
import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { tokenForSession, type ApiToken } from "@/lib/api-token";

/**
 * A fresh API token for the signed-in user, for calls the browser makes
 * directly (creating a run, live updates). The session cookie authenticates
 * this same-origin request; the token itself is never stored in a cookie.
 */
export async function GET() {
  const token = await tokenForSession(await auth());
  const headers = { "cache-control": "no-store" };
  if (!token) {
    const body: ApiErrorBody = { error: { code: "UNAUTHENTICATED", message: "Sign in required" } };
    return NextResponse.json(body, { status: 401, headers });
  }
  return NextResponse.json({ data: token } satisfies ApiSuccess<ApiToken>, { headers });
}
