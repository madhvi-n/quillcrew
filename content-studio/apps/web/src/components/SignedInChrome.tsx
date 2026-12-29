"use client";

import type { ReactNode } from "react";
import { usePathname } from "@/i18n/navigation";
import { isSharedPagePath } from "@/lib/share";

/**
 * The navigation and user menu. Hidden on share-link pages, which are for people
 * who aren't (or needn't be) signed in, even when the owner opens their own link.
 */
export function SignedInChrome({ children }: { children: ReactNode }) {
  return isSharedPagePath(usePathname()) ? null : children;
}
