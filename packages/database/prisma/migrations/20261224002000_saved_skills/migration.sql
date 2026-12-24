-- CreateEnum
CREATE TYPE "SavedSkillStatus" AS ENUM ('SAVED', 'IN_CV', 'ASK', 'COVERED');

-- CreateTable
CREATE TABLE "SavedSkill" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" "SavedSkillStatus" NOT NULL DEFAULT 'SAVED',
    "roles" "CvRole"[],
    "entry" TEXT,
    "detail" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "userId" TEXT NOT NULL,

    CONSTRAINT "SavedSkill_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SavedSkill_userId_name_key" ON "SavedSkill"("userId", "name");

-- AddForeignKey
ALTER TABLE "SavedSkill" ADD CONSTRAINT "SavedSkill_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;
