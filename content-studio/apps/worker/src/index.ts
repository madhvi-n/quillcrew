import { createGenerationRepository, createPostVersionRepository, createPrismaClient } from "@studio/db";
import {
  createChatClient,
  createPipeline,
  createTavilyResearcher,
  PromptStore,
  type MemoryStore,
} from "@studio/pipeline";
import {
  IMPROVE_VERSION_JOB_NAME,
  describeError,
  type GenerationJobData,
  type ImproveVersionJobData,
  type StudioJobData,
} from "@studio/shared";
import { onShutdown } from "@studio/shared/node";
import { Worker, type Job } from "bullmq";
import { Redis } from "ioredis";
import { pino } from "pino";
import { loadConfig } from "./config";
import { createImproveProcessor } from "./improve";
import { createProcessor } from "./processor";
import { createLangfuseTracing, noTracing } from "./tracing";

const config = loadConfig();
const logger = pino({
  level: config.log.level,
  base: { service: "worker" },
  ...(config.log.pretty
    ? {
        transport: {
          target: "pino-pretty",
          options: { translateTime: "SYS:HH:MM:ss", ignore: "pid,hostname" },
        },
      }
    : {}),
});

const prisma = createPrismaClient({ url: config.databaseUrl });
const repo = createGenerationRepository(prisma);
const versions = createPostVersionRepository(prisma);

const prompts = new PromptStore(config.prompts.dir, { cache: config.prompts.cache });
await prompts.load(config.prompts.defaultVersion); // Fail at boot if the prompts are broken.

const llmOptions = {
  timeoutMs: config.llm.timeoutMs,
  maxRetries: config.llm.maxRetries,
  structuredOutputs: config.llm.structuredOutputs,
};
const agentClient = createChatClient({
  ...llmOptions,
  baseURL: config.agent.baseURL,
  apiKey: config.agent.apiKey,
});
const judgeClient = !config.judge
  ? null
  : config.judge.sharesEndpoint
    ? agentClient
    : createChatClient({ ...llmOptions, baseURL: config.judge.baseURL, apiKey: config.judge.apiKey });

// Memory is per user: the pipeline passes the run's owner, and a run is saved on its own row.
const memory: MemoryStore = {
  findRelevant: (topic, options) =>
    config.memory.topK === 0
      ? Promise.resolve([])
      : repo.findMemory(topic, { ...options, candidateLimit: config.memory.candidateLimit }),
  save: (run) => repo.complete(run.runId, run),
};

const pipeline = createPipeline({
  prompts,
  agent: {
    client: agentClient,
    model: config.agent.model,
    temperature: config.agent.temperature,
    maxTokens: config.agent.maxTokens,
  },
  judge:
    config.judge && judgeClient
      ? {
          client: judgeClient,
          model: config.judge.model,
          temperature: config.judge.temperature,
          maxTokens: config.judge.maxTokens,
        }
      : null,
  researcher: createTavilyResearcher(config.research),
  memory,
  settings: {
    memory: {
      topK: config.memory.topK,
      minOverlap: config.memory.minOverlap,
      snippetChars: config.memory.snippetChars,
    },
    contentLocale: config.contentLocale,
  },
});

const tracing = config.langfuse ? createLangfuseTracing(config.langfuse) : noTracing;
logger.info({ langfuse: config.langfuse ? config.langfuse.baseUrl : "off" }, "Tracing");

const models = { agent: config.agent.model, judge: config.judge?.model ?? null };
const processGeneration = createProcessor({ repo, pipeline, models, logger, tracing });
const processImprovement = createImproveProcessor({ versions, pipeline, models, logger, tracing });

/** Improvements (`improve-version`) share the queue with runs (`generate-post`); the job name says which. */
const isImprovement = (job: Job<StudioJobData>): job is Job<ImproveVersionJobData> =>
  job.name === IMPROVE_VERSION_JOB_NAME;

const worker = new Worker<StudioJobData>(
  config.queue.name,
  (job) => (isImprovement(job) ? processImprovement(job) : processGeneration(job as Job<GenerationJobData>)),
  {
    // Workers block on Redis, so BullMQ requires maxRetriesPerRequest: null.
    connection: new Redis(config.redisUrl, { maxRetriesPerRequest: null }),
    prefix: config.queue.prefix,
    concurrency: config.worker.concurrency,
    lockDuration: config.worker.lockDurationMs,
    stalledInterval: config.worker.stalledIntervalMs,
    maxStalledCount: config.worker.maxStalledCount,
  },
);

worker.on("ready", () =>
  logger.info(
    { queue: config.queue.name, concurrency: config.worker.concurrency, model: config.agent.model },
    "Worker ready",
  ),
);
worker.on("error", (error) => logger.error({ err: error }, "Worker error"));
// Safety net for jobs that died without reaching the processor's catch (e.g. stalled too often).
worker.on("failed", (job, error) => {
  if (!job || job.attemptsMade < (job.opts.attempts ?? 1)) return;
  const detail = describeError(error);
  if (isImprovement(job)) {
    versions
      .fail(job.data.versionId, { code: "PIPELINE_ERROR", detail })
      .catch((failError: unknown) => logger.error({ err: failError }, "Could not mark version failed"));
    return;
  }
  repo
    .fail((job.data as GenerationJobData).generationId, { code: "PIPELINE_ERROR", step: null, detail })
    .catch((failError: unknown) => logger.error({ err: failError }, "Could not mark generation failed"));
});

onShutdown(
  async () => {
    await worker.close(); // Lets in-flight jobs finish (bounded by SHUTDOWN_TIMEOUT_MS).
    await tracing.shutdown(); // Sends the last buffered spans and scores.
    await prisma.$disconnect();
  },
  { timeoutMs: config.shutdownTimeoutMs, logger },
);
