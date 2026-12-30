-- AlterTable
ALTER TABLE "generations" ADD COLUMN     "steps" JSONB NOT NULL DEFAULT '[]';
