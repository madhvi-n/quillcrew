-- Users, and an owner for every generation.
-- Existing rows are backfilled to a placeholder user (legacy@localhost) before
-- the column becomes NOT NULL, so no data is lost. Move them to a real account
-- with `npm run db:assign-owner -- --email you@example.com`.

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT,
    "image" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- AlterTable: nullable first, so existing rows can be backfilled.
ALTER TABLE "generations" ADD COLUMN "user_id" UUID;

-- Backfill (only when there is something to own).
INSERT INTO "users" ("id", "email", "name", "updated_at")
SELECT gen_random_uuid(), 'legacy@localhost', 'Runs from before sign-in', CURRENT_TIMESTAMP
WHERE EXISTS (SELECT 1 FROM "generations");

UPDATE "generations"
SET "user_id" = (SELECT "id" FROM "users" WHERE "email" = 'legacy@localhost')
WHERE "user_id" IS NULL;

ALTER TABLE "generations" ALTER COLUMN "user_id" SET NOT NULL;

-- CreateIndex
CREATE INDEX "generations_user_id_created_at_id_idx" ON "generations"("user_id", "created_at" DESC, "id" DESC);

-- AddForeignKey
ALTER TABLE "generations" ADD CONSTRAINT "generations_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
