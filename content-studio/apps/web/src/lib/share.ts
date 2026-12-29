import { POST_LIMITS } from "@studio/shared";

/**
 * Public share-link pages live at /s/<token> (with or without a locale prefix).
 * The proxy lets signed-out visitors through, and the app shell hides the
 * signed-in navigation there.
 */
export const SHARED_PAGE_PREFIX = "/s/";

export function sharedPagePath(token: string): string {
  return `${SHARED_PAGE_PREFIX}${encodeURIComponent(token)}`;
}

/** `path` without the locale prefix. */
export function isSharedPagePath(path: string): boolean {
  return path.startsWith(SHARED_PAGE_PREFIX);
}

/** LinkedIn's limit for one post. Longer text can't be posted, so the composer link is disabled. */
export const POST_MAX_LENGTH = POST_LIMITS.postMaxLength;

/**
 * Opens LinkedIn's post composer with the text filled in. The author reviews it and posts it
 * themselves: nothing is posted on their behalf and no LinkedIn API is called.
 */
export function linkedInComposerUrl(text: string): string {
  return `https://www.linkedin.com/feed/?shareActive=true&text=${encodeURIComponent(text)}`;
}
