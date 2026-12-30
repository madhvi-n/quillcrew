/**
 * Langfuse tracing for the worker. With LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY set, every
 * job becomes a trace: one span per pipeline step, one generation per LLM call (tokens, cost,
 * latency), and the validator and judge results as trace scores. Without them nothing is
 * registered, the pipeline's observations are no-ops, and nothing leaves the worker.
 */
import { LangfuseClient } from "@langfuse/client";
import { LangfuseSpanProcessor } from "@langfuse/otel";
import { getActiveTraceId, propagateAttributes, startActiveObservation } from "@langfuse/tracing";
import { NodeTracerProvider, type SpanExporter } from "@opentelemetry/sdk-trace-node";

export interface LangfuseConfig {
  publicKey: string;
  secretKey: string;
  baseUrl: string;
  /** Shown as the trace environment, e.g. production or development. */
  environment: string;
  /** The app version, shown as the trace release. */
  release: string;
}

export interface TraceInfo {
  /** The trace's name in Langfuse: the job type. */
  name: string;
  userId: string;
  /** Groups a run's generation and its later improvements. */
  sessionId: string;
  tags: string[];
  metadata: Record<string, string>;
}

/** A numeric score on the current trace (e.g. judge_overall). Null values are skipped. */
export type ScoreTrace = (name: string, value: number | null) => void;

export interface Tracing {
  /** Runs one job inside a trace. Spans the pipeline opens inside `fn` nest under it. */
  trace<T>(info: TraceInfo, fn: (score: ScoreTrace) => Promise<T>): Promise<T>;
  /** Sends whatever is still buffered. Call on shutdown. */
  shutdown(): Promise<void>;
}

export const noTracing: Tracing = {
  trace: (_info, fn) => fn(() => {}),
  shutdown: async () => {},
};

/** Replaces the network side in tests: where spans go, and where scores go. */
export interface TracingOverrides {
  exporter: SpanExporter;
  createScore: (score: { traceId: string; name: string; value: number }) => void;
}

export function createLangfuseTracing(config: LangfuseConfig, overrides?: TracingOverrides): Tracing {
  const credentials = { publicKey: config.publicKey, secretKey: config.secretKey, baseUrl: config.baseUrl };
  const processor = new LangfuseSpanProcessor({
    ...credentials,
    environment: config.environment,
    release: config.release,
    ...(overrides ? { exporter: overrides.exporter } : {}),
  });
  const provider = new NodeTracerProvider({ spanProcessors: [processor] });
  // Also installs the AsyncLocalStorage context manager that nests the pipeline's spans.
  provider.register();
  const client = new LangfuseClient(credentials);
  const createScore = overrides?.createScore ?? ((score) => client.score.create(score));

  return {
    trace(info, fn) {
      return propagateAttributes(
        {
          traceName: info.name,
          userId: info.userId,
          sessionId: info.sessionId,
          tags: info.tags,
          metadata: info.metadata,
          version: config.release,
        },
        () =>
          startActiveObservation(info.name, async (span) => {
            const traceId = getActiveTraceId();
            const score: ScoreTrace = (name, value) => {
              if (traceId && value !== null) createScore({ traceId, name, value });
            };
            try {
              return await fn(score);
            } catch (error) {
              span.update({
                level: "ERROR",
                statusMessage: error instanceof Error ? error.message : String(error),
              });
              throw error;
            }
          }),
      );
    },
    async shutdown() {
      await Promise.allSettled([client.shutdown(), provider.shutdown()]);
    },
  };
}
