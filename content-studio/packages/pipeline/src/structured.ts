/**
 * Asking an agent for JSON that must match a zod schema. A reply that doesn't parse or
 * doesn't match is sent back once with the validation errors; a second bad reply fails.
 */
import { z } from "zod";
import { parseJsonObject } from "./json";
import type { ResponseFormat } from "./llm";

export class StructuredOutputError extends Error {
  override readonly name = "StructuredOutputError";
  constructor(
    message: string,
    /** The last reply, kept for callers that can still use raw text (research). */
    readonly lastReply: string,
  ) {
    super(message);
  }
}

/**
 * Sends one user message (with the reply's JSON Schema) and returns the reply text. `attempt`
 * is 2 for the repair retry.
 */
export type Send = (user: string, responseFormat: ResponseFormat, attempt: number) => Promise<string>;

export interface StructuredReply<T> {
  value: T;
  /** The reply that matched: the first one, or the corrected one. */
  reply: string;
  repaired: boolean;
}

/** Parses a reply against the schema; returns the error to show the model when it doesn't match. */
function check<T>(
  schema: z.ZodType<T>,
  reply: string,
): { ok: true; value: T } | { ok: false; error: string } {
  let json: Record<string, unknown>;
  try {
    json = parseJsonObject(reply);
  } catch (error) {
    return {
      ok: false,
      error: `not a JSON object (${error instanceof Error ? error.message : String(error)})`,
    };
  }
  const result = schema.safeParse(json);
  return result.success
    ? { ok: true, value: result.data }
    : { ok: false, error: z.prettifyError(result.error) };
}

function repairPrompt(task: string, reply: string, error: string): string {
  return [
    task,
    "",
    "Your previous reply could not be used:",
    error,
    "",
    "Previous reply:",
    reply.trim() || "(empty)",
    "",
    "Reply again with only the corrected JSON object.",
  ].join("\n");
}

/** Builds the `response_format` JSON Schema from a schema's input side. */
export function responseFormatOf(name: string, schema: z.ZodType): ResponseFormat {
  return { name, schema: z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) };
}

export async function askStructured<T>(
  schema: z.ZodType<T>,
  name: string,
  task: string,
  send: Send,
): Promise<StructuredReply<T>> {
  const format = responseFormatOf(name, schema);
  const first = await send(task, format, 1);
  const checked = check(schema, first);
  if (checked.ok) return { value: checked.value, reply: first, repaired: false };

  const second = await send(repairPrompt(task, first, checked.error), format, 2);
  const rechecked = check(schema, second);
  if (rechecked.ok) return { value: rechecked.value, reply: second, repaired: true };
  throw new StructuredOutputError(`${name} reply did not match its schema: ${rechecked.error}`, second);
}
