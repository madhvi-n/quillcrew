/**
 * Request validation. Limits come from each app's configuration, so the
 * schemas are built by factories instead of baking numbers in.
 */
import { z } from "zod";
import {
  DEFAULT_POST_TYPE,
  DEFAULT_TONE,
  GENERATION_STATUSES,
  POST_LIMITS,
  POST_TYPES,
  PROMPT_VERSION_PATTERN,
  TONES,
} from "./catalog";
import { isValidTimeZone } from "./text";

/** HTML GET forms send `?status=` for "All"; treat empty strings as absent. */
function optionalParam<T extends z.ZodType>(schema: T) {
  return z.preprocess((value) => (value === "" ? undefined : value), schema.optional());
}

export const generationIdSchema = z.uuid();
export const generationParamsSchema = z.object({ id: generationIdSchema });

export const promptVersionSchema = z.string().regex(PROMPT_VERSION_PATTERN);
export const promptVersionParamsSchema = z.object({ version: promptVersionSchema });

export interface RequestLimits {
  topicMaxLength: number;
  searchMaxLength: number;
  pageSizeDefault: number;
  pageSizeMax: number;
}

export function createGenerationBodySchema(limits: Pick<RequestLimits, "topicMaxLength">) {
  return z.object({
    topic: z.string().trim().min(1).max(limits.topicMaxLength),
    tone: z.enum(TONES).default(DEFAULT_TONE),
    postType: z.enum(POST_TYPES).default(DEFAULT_POST_TYPE),
    promptVersion: optionalParam(promptVersionSchema),
  });
}
export type CreateGenerationBody = z.output<ReturnType<typeof createGenerationBodySchema>>;

export function createListGenerationsQuerySchema(limits: RequestLimits) {
  return z.object({
    status: optionalParam(z.enum(GENERATION_STATUSES)),
    tone: optionalParam(z.enum(TONES)),
    postType: optionalParam(z.enum(POST_TYPES)),
    q: optionalParam(z.string().trim().min(1).max(limits.searchMaxLength)),
    cursor: optionalParam(generationIdSchema),
    limit: z.coerce.number().int().min(1).max(limits.pageSizeMax).default(limits.pageSizeDefault),
  });
}
export type ListGenerationsQuery = z.output<ReturnType<typeof createListGenerationsQuerySchema>>;

export const insightsQuerySchema = z.object({
  tz: optionalParam(z.string().refine(isValidTimeZone, { message: "Unknown IANA time zone" })),
});

/* ── Post versions and share links ────────────────────────────────────── */

export const versionParamsSchema = z.object({ id: generationIdSchema, versionId: z.uuid() });
export const shareParamsSchema = z.object({ id: generationIdSchema, shareId: z.uuid() });
export const suggestionParamsSchema = z.object({ id: generationIdSchema, suggestionId: z.uuid() });

/** Share tokens are 32 random bytes in base64url (43 characters). */
export const SHARE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
export const shareTokenParamsSchema = z.object({ token: z.string().regex(SHARE_TOKEN_PATTERN) });

export const createVersionBodySchema = z.object({
  content: z.string().trim().min(1).max(POST_LIMITS.postMaxLength),
  basedOnVersionId: z.uuid().optional(),
});
export type CreateVersionBody = z.output<typeof createVersionBodySchema>;

export const improveVersionBodySchema = z.object({
  feedback: z.string().trim().min(1).max(POST_LIMITS.feedbackMaxLength),
});
export type ImproveVersionBody = z.output<typeof improveVersionBodySchema>;

export const updateSuggestionBodySchema = z.object({ resolved: z.boolean() });
export type UpdateSuggestionBody = z.output<typeof updateSuggestionBodySchema>;

export const createSuggestionBodySchema = z.object({
  /** Blank means anonymous. */
  authorName: z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    z.string().trim().max(POST_LIMITS.authorNameMaxLength).optional(),
  ),
  body: z.string().trim().min(1).max(POST_LIMITS.suggestionMaxLength),
});
export type CreateSuggestionBody = z.output<typeof createSuggestionBodySchema>;
