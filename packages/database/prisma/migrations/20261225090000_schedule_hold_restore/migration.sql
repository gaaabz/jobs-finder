-- CreateEnum
CREATE TYPE "DismissReason" AS ENUM ('ROLE', 'TECHNOLOGY', 'SENIORITY', 'SALARY', 'LOCATION', 'COMPANY', 'OTHER');

-- CreateEnum
CREATE TYPE "ScoringHoldReason" AS ENUM ('QUOTA', 'FAILURE');

-- AlterEnum
ALTER TYPE "PipelineEventType" ADD VALUE 'RESTORED';

-- AlterTable
ALTER TABLE "UserJob" ADD COLUMN     "dismissReason" "DismissReason";

-- AlterTable
ALTER TABLE "UserSettings" DROP COLUMN "scheduleCron",
DROP COLUMN "scheduleEnabled",
ADD COLUMN     "notifyNewJobs" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "SystemSettings" ADD COLUMN     "favoriteModels" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "scoringHoldReason" "ScoringHoldReason",
ADD COLUMN     "scoringHoldUntil" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "SearchSchedule" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "source" "SourceName",
    "times" TEXT[],
    "days" INTEGER[],
    "catchUp" BOOLEAN NOT NULL DEFAULT true,
    "since" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SearchSchedule_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SearchSchedule_userId_idx" ON "SearchSchedule"("userId");

-- AddForeignKey
ALTER TABLE "SearchSchedule" ADD CONSTRAINT "SearchSchedule_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;
