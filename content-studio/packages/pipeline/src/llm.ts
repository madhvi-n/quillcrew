import { startActiveObservation } from "@langfuse/tracing";
import OpenAI from "openai";
import { describeError } from "./errors";

export interface ChatRequest {
  model: string;
  /** Omitted for the judge, which (as in the Python version) gets a single user message. */
  system?: string;
  user: string;
  temperature: number;
  maxTokens: number;
  /** Names the call in traces: the agent, and 2 for a repair retry (see structured.ts). */
  trace?: { name: string; attempt: number };
  /** JSON Schema for the reply. Sent only when the client has structured outputs on. */
  responseFormat?: ResponseFormat;
  signal?: AbortSignal;
}

/** A named JSON Schema, sent as OpenAI's `response_format: { type: "json_schema" }`. */
export interface ResponseFormat {
  name: string;
  schema: Record<string, unknown>;
}

export interface ChatClient {
  complete(request: ChatRequest): Promise<string>;
}

export interface ChatClientOptions {
  /** Any OpenAI-compatible endpoint; Gemini's is the default in .env.example. */
  baseURL: string;
  apiKey: string;
  timeoutMs: number;
  maxRetries: number;
  /**
   * Send each request's JSON Schema as `response_format` (LLM_STRUCTURED_OUTPUTS). Off by
   * default: support differs between OpenAI-compatible endpoints. Replies are validated with
   * zod either way.
   */
  structuredOutputs?: boolean;
  /** Replaces the HTTP transport (tests). */
  fetch?: typeof fetch;
}

/** One HTTP client per endpoint; the SDK pools connections and retries 429/5xx itself. */
export function createChatClient(options: ChatClientOptions): ChatClient {
  const client = new OpenAI({
    baseURL: options.baseURL,
    apiKey: options.apiKey,
    timeout: options.timeoutMs,
    maxRetries: options.maxRetries,
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });

  return {
    complete({ model, system, user, temperature, maxTokens, responseFormat, trace, signal }) {
      const messages: OpenAI.Chat.ChatCompletionMessageParam[] = [];
      if (system) messages.push({ role: "system", content: system });
      messages.push({ role: "user", content: user });

      // One Langfuse generation per call (model, prompt, reply, tokens). Without a registered
      // tracer (LANGFUSE_* unset) the observation is a no-op.
      return startActiveObservation(
        trace?.name ?? "llm",
        async (generation) => {
          generation.update({
            model,
            input: messages,
            modelParameters: { temperature, max_tokens: maxTokens },
            metadata: { attempt: trace?.attempt ?? 1 },
          });
          try {
            // Gemini "thinking" models spend hidden tokens from this same budget; too
            // low a cap silently returns empty content (see AGENT_MAX_TOKENS).
            const completion = await client.chat.completions.create(
              {
                model,
                messages,
                temperature,
                max_tokens: maxTokens,
                ...(options.structuredOutputs && responseFormat
                  ? { response_format: { type: "json_schema", json_schema: responseFormat } }
                  : {}),
              },
              signal ? { signal } : undefined,
            );
            const content = completion.choices[0]?.message.content ?? "";
            generation.update({
              output: content,
              ...(completion.usage
                ? {
                    usageDetails: {
                      input: completion.usage.prompt_tokens,
                      output: completion.usage.completion_tokens,
                      total: completion.usage.total_tokens,
                    },
                  }
                : {}),
            });
            return content;
          } catch (error) {
            generation.update({ level: "ERROR", statusMessage: describeError(error) });
            throw error;
          }
        },
        { asType: "generation" },
      );
    },
  };
}
