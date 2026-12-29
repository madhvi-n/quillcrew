/**
 * Prompt-version evaluation: queues a fixed set of topics with one prompt
 * version, as ordinary generations tagged source=EVAL. The running worker
 * processes them like any other run, so they show up in History, and
 * Insights compares judge scores per prompt version on these runs.
 *
 *   npm run eval -- --version v2 --email you@example.com              (from content-studio/)
 *   npm run eval -- --version v2 --dry-run                            print what would be queued
 *   npm run eval -- --version v2 --email you@example.com --wait       queue, wait, print a summary
 *   npm run eval -- --version v2 --email you@example.com --topics path/to/topics.json
 *
 * Runs belong to the user with that email (created if missing; use the email
 * you sign in with), so they appear in that user's History and Insights.
 *
 * Each run costs real Gemini and Tavily calls. The worker (`npm run dev`) must
 * be running for queued runs to start.
 */
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createGenerationRepository, createPrismaClient, createUserRepository } from "@studio/db";
import { PromptStore } from "@studio/pipeline/prompts";
import {
  GENERATION_JOB_NAME,
  PROMPT_VERSION_PATTERN,
  backendEnvShape,
  createGenerationBodySchema,
  describeError,
  envInt,
  isTerminalStatus,
  parseEnv,
  type GenerationJobData,
} from "@studio/shared";
import { resolveWorkspacePath } from "@studio/shared/node";
import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { z } from "zod";

const DEFAULT_TOPICS_FILE = fileURLToPath(new URL("./eval-topics.json", import.meta.url));
const POLL_INTERVAL_MS = 5_000;

const { values: args } = parseArgs({
  options: {
    version: { type: "string" },
    email: { type: "string" },
    topics: { type: "string" },
    "dry-run": { type: "boolean", default: false },
    wait: { type: "boolean", default: false },
  },
  strict: true,
});

// Same variables and defaults as the API, so eval jobs behave like jobs queued from the UI.
const env = parseEnv(
  z.object({
    DATABASE_URL: backendEnvShape.DATABASE_URL,
    REDIS_URL: backendEnvShape.REDIS_URL,
    QUEUE_NAME: backendEnvShape.QUEUE_NAME,
    QUEUE_PREFIX: backendEnvShape.QUEUE_PREFIX,
    PROMPTS_DIR: backendEnvShape.PROMPTS_DIR,
    QUEUE_JOB_ATTEMPTS: envInt(1, { min: 1, max: 10 }),
    QUEUE_BACKOFF_MS: envInt(5_000, { min: 0 }),
    QUEUE_KEEP_COMPLETED: envInt(1_000, { min: 0 }),
    QUEUE_KEEP_FAILED: envInt(5_000, { min: 0 }),
    TOPIC_MAX_LENGTH: envInt(500, { min: 1 }),
  }),
  "eval",
);

async function loadTopics(file: string) {
  const entry = createGenerationBodySchema({ topicMaxLength: env.TOPIC_MAX_LENGTH }).omit({
    promptVersion: true,
  });
  const raw: unknown = JSON.parse(await readFile(file, "utf8"));
  return z.array(entry).min(1).parse(raw);
}

async function main(): Promise<void> {
  const version = args.version;
  if (!version || !PROMPT_VERSION_PATTERN.test(version)) {
    throw new Error("Pass the prompt version to evaluate, e.g. `npm run eval -- --version v2`.");
  }

  // Loads and validates every prompt file, so a broken version fails here, not in the worker.
  await new PromptStore(resolveWorkspacePath(env.PROMPTS_DIR), { cache: false }).load(version);

  const topicsFile = args.topics ? resolveWorkspacePath(args.topics) : DEFAULT_TOPICS_FILE;
  const topics = await loadTopics(topicsFile);
  console.log(`Prompt version ${version}: ${topics.length} topics from ${topicsFile}`);

  if (args["dry-run"]) {
    for (const [index, topic] of topics.entries()) {
      console.log(`  ${index + 1}. [${topic.tone} / ${topic.postType}] ${topic.topic}`);
    }
    console.log("Dry run: nothing was queued.");
    return;
  }

  const email = z.email().safeParse(args.email);
  if (!email.success) {
    throw new Error(
      "Pass the email of the user who owns the runs, e.g. `npm run eval -- --version v2 --email you@example.com`.",
    );
  }

  const prisma = createPrismaClient({ url: env.DATABASE_URL });
  const repo = createGenerationRepository(prisma);
  const users = createUserRepository(prisma);
  const queue = new Queue<GenerationJobData>(env.QUEUE_NAME, {
    connection: new Redis(env.REDIS_URL, { maxRetriesPerRequest: null }),
    prefix: env.QUEUE_PREFIX,
    defaultJobOptions: {
      attempts: env.QUEUE_JOB_ATTEMPTS,
      backoff: { type: "exponential", delay: env.QUEUE_BACKOFF_MS },
      removeOnComplete: { count: env.QUEUE_KEEP_COMPLETED },
      removeOnFail: { count: env.QUEUE_KEEP_FAILED },
    },
  });

  try {
    if ((await queue.getWorkersCount()) === 0) {
      console.warn("No worker is connected to the queue; runs will wait until one starts (npm run dev).");
    }

    const owner = await users.upsertByEmail({ email: email.data });
    const ids: string[] = [];
    for (const topic of topics) {
      const generation = await repo.create({
        ...topic,
        userId: owner.id,
        promptVersion: version,
        source: "EVAL",
      });
      try {
        await queue.add(GENERATION_JOB_NAME, { generationId: generation.id }, { jobId: generation.id });
      } catch (error) {
        await repo.fail(generation.id, { code: "ENQUEUE_FAILED", step: null, detail: describeError(error) });
        throw error;
      }
      ids.push(generation.id);
      console.log(`  queued ${generation.id}  ${topic.topic}`);
    }
    console.log(
      `Queued ${ids.length} runs for ${owner.email}. Follow them in History; Insights compares prompt versions.`,
    );

    if (args.wait) await waitForRuns(repo, ids);
  } finally {
    await queue.close();
    await prisma.$disconnect();
  }
}

async function waitForRuns(
  repo: ReturnType<typeof createGenerationRepository>,
  ids: string[],
): Promise<void> {
  console.log("Waiting for the worker to finish (Ctrl+C stops waiting; the runs continue)…");
  let pending = ids.length;
  while (pending > 0) {
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    const runs = await Promise.all(ids.map((id) => repo.findRunInput(id)));
    const left = runs.filter((run) => run && !isTerminalStatus(run.status)).length;
    if (left !== pending) console.log(`  ${ids.length - left}/${ids.length} finished`);
    pending = left;
  }

  const details = await Promise.all(ids.map((id) => repo.findById(id)));
  const scores = details.flatMap((run) => (run?.judgeScore == null ? [] : [run.judgeScore]));
  const failed = details.filter((run) => run?.status === "FAILED").length;
  const average = scores.length ? (scores.reduce((sum, n) => sum + n, 0) / scores.length).toFixed(2) : "n/a";
  console.log(`Done: ${scores.length} judged, ${failed} failed, average judge score ${average}.`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
