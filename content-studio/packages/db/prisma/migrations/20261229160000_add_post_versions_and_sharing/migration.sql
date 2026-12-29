-- Post versions (edits and AI improvements of a successful run's post) and
-- public share links that collect suggestions.
-- The generations row keeps the original run unchanged; version 1 is a copy of
-- it, backfilled below for every successful run that has a post.

-- CreateEnum
CREATE TYPE "PostVersionSource" AS ENUM ('GENERATED', 'EDITED', 'IMPROVED');

-- CreateTable
CREATE TABLE "post_versions" (
    "id" UUID NOT NULL,
    "generation_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "source" "PostVersionSource" NOT NULL,
    "content" TEXT,
    "hook" TEXT,
    "word_count" INTEGER,
    "feedback" TEXT,
    "based_on_version_id" UUID,
    "status" "GenerationStatus" NOT NULL DEFAULT 'SUCCEEDED',
    "validator_score" DOUBLE PRECISION,
    "judge_score" DOUBLE PRECISION,
    "validation" JSONB,
    "judge" JSONB,
    "issues" JSONB NOT NULL DEFAULT '[]',
    "failure_code" TEXT,
    "failure_detail" TEXT,
    "agent_model" TEXT,
    "judge_model" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "post_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "post_shares" (
    "id" UUID NOT NULL,
    "generation_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMPTZ(3),

    CONSTRAINT "post_shares_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "post_suggestions" (
    "id" UUID NOT NULL,
    "share_id" UUID NOT NULL,
    "generation_id" UUID NOT NULL,
    "version_id" UUID,
    "author_name" TEXT,
    "body" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMPTZ(3),

    CONSTRAINT "post_suggestions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "post_versions_user_id_created_at_idx" ON "post_versions"("user_id", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "post_versions_generation_id_number_key" ON "post_versions"("generation_id", "number");

-- CreateIndex
CREATE UNIQUE INDEX "post_shares_token_hash_key" ON "post_shares"("token_hash");

-- CreateIndex
CREATE INDEX "post_shares_generation_id_created_at_idx" ON "post_shares"("generation_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "post_suggestions_generation_id_created_at_idx" ON "post_suggestions"("generation_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "post_suggestions_share_id_idx" ON "post_suggestions"("share_id");

-- AddForeignKey
ALTER TABLE "post_versions" ADD CONSTRAINT "post_versions_generation_id_fkey" FOREIGN KEY ("generation_id") REFERENCES "generations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_versions" ADD CONSTRAINT "post_versions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_versions" ADD CONSTRAINT "post_versions_based_on_version_id_fkey" FOREIGN KEY ("based_on_version_id") REFERENCES "post_versions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_shares" ADD CONSTRAINT "post_shares_generation_id_fkey" FOREIGN KEY ("generation_id") REFERENCES "generations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_shares" ADD CONSTRAINT "post_shares_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_suggestions" ADD CONSTRAINT "post_suggestions_share_id_fkey" FOREIGN KEY ("share_id") REFERENCES "post_shares"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_suggestions" ADD CONSTRAINT "post_suggestions_generation_id_fkey" FOREIGN KEY ("generation_id") REFERENCES "generations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_suggestions" ADD CONSTRAINT "post_suggestions_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "post_versions"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Backfill version 1 (GENERATED) for every successful run with a post, owned by the run's owner.
INSERT INTO "post_versions" (
    "id", "generation_id", "user_id", "number", "source", "content", "hook", "word_count", "status",
    "validator_score", "judge_score", "validation", "judge", "issues", "agent_model", "judge_model",
    "created_at", "updated_at"
)
SELECT gen_random_uuid(), g."id", g."user_id", 1, 'GENERATED', g."post_content", g."hook",
       CASE WHEN jsonb_typeof(g."post"->'wordCount') = 'number'
            THEN round((g."post"->>'wordCount')::numeric)::int END,
       'SUCCEEDED', g."validator_score", g."judge_score", g."validation", g."judge", g."issues",
       g."agent_model", g."judge_model", COALESCE(g."finished_at", g."created_at"), CURRENT_TIMESTAMP
FROM "generations" g
WHERE g."status" = 'SUCCEEDED' AND g."post_content" IS NOT NULL;
