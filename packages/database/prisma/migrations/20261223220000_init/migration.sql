-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "JobStatus" AS ENUM ('DISCOVERED', 'SCORING_PENDING', 'PASSED', 'REJECTED', 'APPLIED', 'DISMISSED');

-- CreateEnum
CREATE TYPE "SourceName" AS ENUM ('LINKEDIN', 'SOMEWHERE', 'GETONBOARD', 'ATS', 'HOWDY', 'STRIDER');

-- CreateEnum
CREATE TYPE "AtsProvider" AS ENUM ('GREENHOUSE', 'LEVER', 'ASHBY');

-- CreateEnum
CREATE TYPE "ScoringProvider" AS ENUM ('CLAUDE', 'JEV', 'OPENAI');

-- CreateEnum
CREATE TYPE "SourceStrategy" AS ENUM ('AUTHENTICATED', 'PUBLIC_GUEST');

-- CreateEnum
CREATE TYPE "Decision" AS ENUM ('PASS', 'REJECT');

-- CreateEnum
CREATE TYPE "WorkMode" AS ENUM ('ONSITE', 'REMOTE', 'HYBRID');

-- CreateEnum
CREATE TYPE "Seniority" AS ENUM ('INTERNSHIP', 'ENTRY_LEVEL', 'ASSOCIATE', 'MID_SENIOR', 'DIRECTOR', 'EXECUTIVE');

-- CreateEnum
CREATE TYPE "EmploymentType" AS ENUM ('FULL_TIME', 'PART_TIME', 'CONTRACT', 'TEMPORARY', 'VOLUNTEER', 'INTERNSHIP', 'OTHER');

-- CreateEnum
CREATE TYPE "CvRole" AS ENUM ('FRONTEND', 'FULLSTACK', 'BACKEND', 'MOBILE', 'AI', 'DATA', 'DEVOPS', 'QA');

-- CreateEnum
CREATE TYPE "RunTrigger" AS ENUM ('MANUAL', 'SCHEDULED');

-- CreateEnum
CREATE TYPE "RunStatus" AS ENUM ('QUEUED', 'RUNNING', 'SUCCESS', 'PARTIAL_SUCCESS', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "RejectionCategory" AS ENUM ('ROLE_MISMATCH', 'TECHNOLOGY_MISMATCH', 'SENIORITY_MISMATCH', 'SALARY_MISMATCH', 'LOCATION_MISMATCH', 'WORK_MODE_MISMATCH', 'EXPERIENCE_MISMATCH', 'LANGUAGE_REQUIREMENT', 'INDUSTRY_MISMATCH', 'EXCLUDED_ROLE', 'EXCLUDED_TECHNOLOGY', 'OVERALL_LOW_MATCH', 'PREFILTER', 'OTHER');

-- CreateEnum
CREATE TYPE "PipelineEventType" AS ENUM ('CARD_FOUND', 'DETAIL_FETCHING', 'DETAIL_FETCHED', 'FILTERED_OUT', 'PERSISTED', 'SCORING_STARTED', 'SCORED', 'PREFILTERED', 'SCORING_FAILED', 'APPLIED', 'DISMISSED', 'RESCUED', 'BURNED');

-- CreateEnum
CREATE TYPE "ProfileImportStatus" AS ENUM ('QUEUED', 'IN_PROGRESS', 'PROPOSED', 'ACCEPTED', 'DISCARDED', 'FAILED');

-- CreateEnum
CREATE TYPE "ScrapeQueueStatus" AS ENUM ('PENDING', 'IN_PROGRESS', 'DONE', 'FILTERED', 'FAILED');

-- CreateEnum
CREATE TYPE "ApplicationStatus" AS ENUM ('QUEUED', 'FILLING', 'NEEDS_LINK', 'NEEDS_REVIEW', 'APPROVED', 'SUBMITTING', 'SUBMITTED', 'UNCERTAIN', 'FAILED', 'CANCELLED');

-- CreateTable
CREATE TABLE "CandidateProfile" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "summary" TEXT,
    "yearsExperience" INTEGER,
    "preferredRoles" TEXT[],
    "skills" JSONB NOT NULL DEFAULT '{}',
    "preferredLocations" TEXT[],
    "workModes" "WorkMode"[],
    "languages" TEXT[],
    "salaryMin" INTEGER,
    "salaryCurrency" TEXT,
    "excludedRoles" TEXT[],
    "excludedTechnologies" TEXT[],
    "excludedCompanies" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "excludedLocations" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "isActive" BOOLEAN NOT NULL DEFAULT false,
    "distilled" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "userId" TEXT,

    CONSTRAINT "CandidateProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProfileImport" (
    "id" TEXT NOT NULL,
    "status" "ProfileImportStatus" NOT NULL DEFAULT 'QUEUED',
    "sourceFileName" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "proposal" JSONB,
    "error" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "leaseUntil" TIMESTAMP(3),
    "model" TEXT,
    "promptVersion" TEXT,
    "roleNotes" JSONB,
    "profileId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "userId" TEXT,

    CONSTRAINT "ProfileImport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CandidateCV" (
    "id" TEXT NOT NULL,
    "candidateProfileId" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "fileType" TEXT NOT NULL,
    "storagePath" TEXT NOT NULL,
    "extractedText" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "userId" TEXT,

    CONSTRAINT "CandidateCV_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RoleCv" (
    "id" TEXT NOT NULL,
    "role" "CvRole" NOT NULL,
    "rank" INTEGER NOT NULL DEFAULT 0,
    "sourceFileName" TEXT NOT NULL,
    "blocks" JSONB NOT NULL,
    "text" TEXT NOT NULL,
    "omitted" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "userId" TEXT NOT NULL,

    CONSTRAINT "RoleCv_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SearchQuery" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "source" "SourceName" NOT NULL,
    "keywords" TEXT NOT NULL,
    "geoId" TEXT,
    "locationLabel" TEXT,
    "postedWithinSeconds" INTEGER,
    "workModes" "WorkMode"[],
    "seniorities" "Seniority"[],
    "employmentTypes" "EmploymentType"[],
    "extraParams" JSONB NOT NULL DEFAULT '{}',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "lastRunAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "userId" TEXT,

    CONSTRAINT "SearchQuery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AtsCompany" (
    "id" TEXT NOT NULL,
    "provider" "AtsProvider" NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AtsCompany_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UserAtsCompanyExclusion" (
    "userId" TEXT NOT NULL,
    "atsCompanyId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserAtsCompanyExclusion_pkey" PRIMARY KEY ("userId","atsCompanyId")
);

-- CreateTable
CREATE TABLE "Job" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "company" TEXT NOT NULL,
    "description" TEXT,
    "requirements" TEXT,
    "responsibilities" TEXT,
    "location" TEXT,
    "workMode" "WorkMode",
    "employmentType" "EmploymentType",
    "seniority" "Seniority",
    "technologies" TEXT[],
    "salaryMin" INTEGER,
    "salaryMax" INTEGER,
    "salaryCurrency" TEXT,
    "status" "JobStatus" NOT NULL DEFAULT 'DISCOVERED',
    "score" INTEGER,
    "decision" "Decision",
    "currentScoreId" TEXT,
    "viewedAt" TIMESTAMP(3),
    "appliedAt" TIMESTAMP(3),
    "dismissedAt" TIMESTAMP(3),
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedAt" TIMESTAMP(3),
    "livenessCheckedAt" TIMESTAMP(3),
    "scoringLeaseUntil" TIMESTAMP(3),
    "deletedAt" TIMESTAMP(3),
    "potentialDuplicateOfId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Job_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "JobPosting" (
    "id" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "source" "SourceName" NOT NULL,
    "externalJobId" TEXT NOT NULL,
    "sourceUrl" TEXT NOT NULL,
    "applicationUrl" TEXT,
    "publishedAt" TIMESTAMP(3),
    "discoveredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "isPrimary" BOOLEAN NOT NULL DEFAULT false,
    "searchQueryId" TEXT,
    "rawData" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "JobPosting_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "JobScore" (
    "id" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "candidateProfileId" TEXT NOT NULL,
    "score" INTEGER NOT NULL,
    "decision" "Decision" NOT NULL,
    "reasonCategory" "RejectionCategory",
    "reason" TEXT NOT NULL,
    "breakdownSkills" INTEGER,
    "breakdownExperience" INTEGER,
    "breakdownRemote" INTEGER,
    "breakdownSalary" INTEGER,
    "matchingSkills" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "missingSkills" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "summary" TEXT,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "promptVersion" TEXT NOT NULL,
    "cvRole" "CvRole",
    "cvReason" TEXT,
    "userJobId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "JobScore_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExecutionRun" (
    "id" TEXT NOT NULL,
    "trigger" "RunTrigger" NOT NULL,
    "status" "RunStatus" NOT NULL DEFAULT 'QUEUED',
    "source" "SourceName",
    "scoringProvider" "ScoringProvider",
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "cancelRequestedAt" TIMESTAMP(3),
    "jobsFound" INTEGER NOT NULL DEFAULT 0,
    "duplicatesFound" INTEGER NOT NULL DEFAULT 0,
    "jobsCreated" INTEGER NOT NULL DEFAULT 0,
    "jobsPrefiltered" INTEGER NOT NULL DEFAULT 0,
    "jobsScored" INTEGER NOT NULL DEFAULT 0,
    "jobsPassed" INTEGER NOT NULL DEFAULT 0,
    "jobsRejected" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "userId" TEXT,

    CONSTRAINT "ExecutionRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SourceExecution" (
    "id" TEXT NOT NULL,
    "executionRunId" TEXT NOT NULL,
    "source" "SourceName" NOT NULL,
    "strategy" "SourceStrategy" NOT NULL,
    "status" "RunStatus" NOT NULL DEFAULT 'QUEUED',
    "jobsFound" INTEGER NOT NULL DEFAULT 0,
    "jobsCreated" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SourceExecution_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ScrapeQueue" (
    "id" TEXT NOT NULL,
    "postingKey" TEXT NOT NULL,
    "source" "SourceName" NOT NULL,
    "searchQueryId" TEXT,
    "runId" TEXT,
    "card" JSONB NOT NULL,
    "status" "ScrapeQueueStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "leaseUntil" TIMESTAMP(3),
    "jobId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ScrapeQueue_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PipelineEvent" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "runId" TEXT,
    "jobId" TEXT,
    "postingKey" TEXT NOT NULL,
    "type" "PipelineEventType" NOT NULL,
    "payload" JSONB,
    "userId" TEXT,

    CONSTRAINT "PipelineEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AppSettings" (
    "id" TEXT NOT NULL DEFAULT 'singleton',
    "minimumScore" INTEGER NOT NULL DEFAULT 70,
    "scoringProvider" "ScoringProvider" NOT NULL DEFAULT 'CLAUDE',
    "scheduleCron" TEXT NOT NULL DEFAULT '0 8 * * *',
    "scheduleEnabled" BOOLEAN NOT NULL DEFAULT false,
    "prefilterEnabled" BOOLEAN NOT NULL DEFAULT true,
    "enabledSources" "SourceName"[] DEFAULT ARRAY['LINKEDIN', 'SOMEWHERE']::"SourceName"[],
    "scoringPaused" BOOLEAN NOT NULL DEFAULT false,
    "scoringConcurrency" INTEGER NOT NULL DEFAULT 3,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AppSettings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UserJob" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "status" "JobStatus" NOT NULL DEFAULT 'DISCOVERED',
    "score" INTEGER,
    "decision" "Decision",
    "currentScoreId" TEXT,
    "cvRole" "CvRole",
    "viewedAt" TIMESTAMP(3),
    "appliedAt" TIMESTAMP(3),
    "dismissedAt" TIMESTAMP(3),
    "deletedAt" TIMESTAMP(3),
    "scoringLeaseUntil" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PostingMatch" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "postingKey" TEXT NOT NULL,
    "searchQueryId" TEXT,
    "filteredReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PostingMatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ApplicationAttempt" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "status" "ApplicationStatus" NOT NULL DEFAULT 'QUEUED',
    "automatic" BOOLEAN NOT NULL DEFAULT false,
    "browserOpen" BOOLEAN NOT NULL DEFAULT false,
    "readyToSend" BOOLEAN NOT NULL DEFAULT false,
    "applyUrl" TEXT,
    "message" TEXT,
    "fields" JSONB NOT NULL DEFAULT '[]',
    "answers" JSONB NOT NULL DEFAULT '{}',
    "submitClickedAt" TIMESTAMP(3),
    "submittedAt" TIMESTAMP(3),
    "confirmation" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ApplicationAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ApplyRecipe" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "site" TEXT NOT NULL,
    "clicks" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "blanks" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "approvedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ApplyRecipe_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ApprovedAnswer" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "question" TEXT NOT NULL,
    "answer" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ApprovedAnswer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UserSettings" (
    "userId" TEXT NOT NULL,
    "minimumScore" INTEGER NOT NULL DEFAULT 70,
    "enabledSources" "SourceName"[] DEFAULT ARRAY['LINKEDIN', 'SOMEWHERE']::"SourceName"[],
    "prefilterEnabled" BOOLEAN NOT NULL DEFAULT true,
    "scheduleCron" TEXT NOT NULL DEFAULT '0 8 * * *',
    "scheduleEnabled" BOOLEAN NOT NULL DEFAULT false,
    "scoringPaused" BOOLEAN NOT NULL DEFAULT false,
    "searchPaused" BOOLEAN NOT NULL DEFAULT false,
    "scoringCvRole" "CvRole",
    "targetRoles" "CvRole"[] DEFAULT ARRAY[]::"CvRole"[],
    "autoApply" BOOLEAN NOT NULL DEFAULT false,
    "answersFile" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserSettings_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "SystemSettings" (
    "id" TEXT NOT NULL DEFAULT 'singleton',
    "scoringProvider" "ScoringProvider" NOT NULL DEFAULT 'CLAUDE',
    "scoringPaused" BOOLEAN NOT NULL DEFAULT false,
    "scoringConcurrency" INTEGER NOT NULL DEFAULT 3,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SystemSettings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "user_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CandidateProfile_isActive_idx" ON "CandidateProfile"("isActive");

-- CreateIndex
CREATE INDEX "CandidateProfile_userId_idx" ON "CandidateProfile"("userId");

-- CreateIndex
CREATE INDEX "ProfileImport_status_createdAt_idx" ON "ProfileImport"("status", "createdAt");

-- CreateIndex
CREATE INDEX "ProfileImport_userId_idx" ON "ProfileImport"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "CandidateCV_candidateProfileId_key" ON "CandidateCV"("candidateProfileId");

-- CreateIndex
CREATE INDEX "CandidateCV_userId_idx" ON "CandidateCV"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "RoleCv_userId_role_key" ON "RoleCv"("userId", "role");

-- CreateIndex
CREATE INDEX "SearchQuery_source_enabled_idx" ON "SearchQuery"("source", "enabled");

-- CreateIndex
CREATE INDEX "SearchQuery_userId_idx" ON "SearchQuery"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "AtsCompany_provider_slug_key" ON "AtsCompany"("provider", "slug");

-- CreateIndex
CREATE INDEX "UserAtsCompanyExclusion_atsCompanyId_idx" ON "UserAtsCompanyExclusion"("atsCompanyId");

-- CreateIndex
CREATE UNIQUE INDEX "Job_currentScoreId_key" ON "Job"("currentScoreId");

-- CreateIndex
CREATE INDEX "Job_status_idx" ON "Job"("status");

-- CreateIndex
CREATE INDEX "Job_score_idx" ON "Job"("score");

-- CreateIndex
CREATE INDEX "Job_status_score_idx" ON "Job"("status", "score");

-- CreateIndex
CREATE INDEX "Job_viewedAt_idx" ON "Job"("viewedAt");

-- CreateIndex
CREATE INDEX "Job_lastSeenAt_idx" ON "Job"("lastSeenAt");

-- CreateIndex
CREATE INDEX "Job_company_idx" ON "Job"("company");

-- CreateIndex
CREATE INDEX "Job_status_closedAt_idx" ON "Job"("status", "closedAt");

-- CreateIndex
CREATE INDEX "JobPosting_jobId_idx" ON "JobPosting"("jobId");

-- CreateIndex
CREATE INDEX "JobPosting_externalJobId_idx" ON "JobPosting"("externalJobId");

-- CreateIndex
CREATE INDEX "JobPosting_searchQueryId_idx" ON "JobPosting"("searchQueryId");

-- CreateIndex
CREATE UNIQUE INDEX "JobPosting_source_externalJobId_key" ON "JobPosting"("source", "externalJobId");

-- CreateIndex
CREATE INDEX "JobScore_jobId_createdAt_idx" ON "JobScore"("jobId", "createdAt");

-- CreateIndex
CREATE INDEX "JobScore_candidateProfileId_idx" ON "JobScore"("candidateProfileId");

-- CreateIndex
CREATE INDEX "JobScore_reasonCategory_idx" ON "JobScore"("reasonCategory");

-- CreateIndex
CREATE INDEX "JobScore_userJobId_idx" ON "JobScore"("userJobId");

-- CreateIndex
CREATE INDEX "ExecutionRun_status_createdAt_idx" ON "ExecutionRun"("status", "createdAt");

-- CreateIndex
CREATE INDEX "ExecutionRun_createdAt_idx" ON "ExecutionRun"("createdAt");

-- CreateIndex
CREATE INDEX "ExecutionRun_userId_idx" ON "ExecutionRun"("userId");

-- CreateIndex
CREATE INDEX "SourceExecution_executionRunId_idx" ON "SourceExecution"("executionRunId");

-- CreateIndex
CREATE UNIQUE INDEX "ScrapeQueue_postingKey_key" ON "ScrapeQueue"("postingKey");

-- CreateIndex
CREATE INDEX "ScrapeQueue_status_createdAt_idx" ON "ScrapeQueue"("status", "createdAt");

-- CreateIndex
CREATE INDEX "PipelineEvent_createdAt_idx" ON "PipelineEvent"("createdAt");

-- CreateIndex
CREATE INDEX "PipelineEvent_runId_idx" ON "PipelineEvent"("runId");

-- CreateIndex
CREATE INDEX "PipelineEvent_postingKey_idx" ON "PipelineEvent"("postingKey");

-- CreateIndex
CREATE INDEX "PipelineEvent_userId_idx" ON "PipelineEvent"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "UserJob_currentScoreId_key" ON "UserJob"("currentScoreId");

-- CreateIndex
CREATE INDEX "UserJob_userId_status_idx" ON "UserJob"("userId", "status");

-- CreateIndex
CREATE INDEX "UserJob_userId_score_idx" ON "UserJob"("userId", "score");

-- CreateIndex
CREATE INDEX "UserJob_userId_status_score_idx" ON "UserJob"("userId", "status", "score");

-- CreateIndex
CREATE INDEX "UserJob_userId_viewedAt_idx" ON "UserJob"("userId", "viewedAt");

-- CreateIndex
CREATE INDEX "UserJob_jobId_idx" ON "UserJob"("jobId");

-- CreateIndex
CREATE UNIQUE INDEX "UserJob_userId_jobId_key" ON "UserJob"("userId", "jobId");

-- CreateIndex
CREATE INDEX "PostingMatch_postingKey_idx" ON "PostingMatch"("postingKey");

-- CreateIndex
CREATE UNIQUE INDEX "PostingMatch_userId_postingKey_key" ON "PostingMatch"("userId", "postingKey");

-- CreateIndex
CREATE INDEX "ApplicationAttempt_userId_status_idx" ON "ApplicationAttempt"("userId", "status");

-- CreateIndex
CREATE INDEX "ApplicationAttempt_jobId_idx" ON "ApplicationAttempt"("jobId");

-- CreateIndex
CREATE UNIQUE INDEX "ApplicationAttempt_userId_jobId_key" ON "ApplicationAttempt"("userId", "jobId");

-- CreateIndex
CREATE UNIQUE INDEX "ApplyRecipe_userId_site_key" ON "ApplyRecipe"("userId", "site");

-- CreateIndex
CREATE UNIQUE INDEX "ApprovedAnswer_userId_key_key" ON "ApprovedAnswer"("userId", "key");

-- CreateIndex
CREATE UNIQUE INDEX "user_email_key" ON "user"("email");

-- AddForeignKey
ALTER TABLE "CandidateProfile" ADD CONSTRAINT "CandidateProfile_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProfileImport" ADD CONSTRAINT "ProfileImport_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "CandidateProfile"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProfileImport" ADD CONSTRAINT "ProfileImport_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CandidateCV" ADD CONSTRAINT "CandidateCV_candidateProfileId_fkey" FOREIGN KEY ("candidateProfileId") REFERENCES "CandidateProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CandidateCV" ADD CONSTRAINT "CandidateCV_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoleCv" ADD CONSTRAINT "RoleCv_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SearchQuery" ADD CONSTRAINT "SearchQuery_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserAtsCompanyExclusion" ADD CONSTRAINT "UserAtsCompanyExclusion_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserAtsCompanyExclusion" ADD CONSTRAINT "UserAtsCompanyExclusion_atsCompanyId_fkey" FOREIGN KEY ("atsCompanyId") REFERENCES "AtsCompany"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Job" ADD CONSTRAINT "Job_potentialDuplicateOfId_fkey" FOREIGN KEY ("potentialDuplicateOfId") REFERENCES "Job"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Job" ADD CONSTRAINT "Job_currentScoreId_fkey" FOREIGN KEY ("currentScoreId") REFERENCES "JobScore"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JobPosting" ADD CONSTRAINT "JobPosting_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JobPosting" ADD CONSTRAINT "JobPosting_searchQueryId_fkey" FOREIGN KEY ("searchQueryId") REFERENCES "SearchQuery"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JobScore" ADD CONSTRAINT "JobScore_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JobScore" ADD CONSTRAINT "JobScore_candidateProfileId_fkey" FOREIGN KEY ("candidateProfileId") REFERENCES "CandidateProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JobScore" ADD CONSTRAINT "JobScore_userJobId_fkey" FOREIGN KEY ("userJobId") REFERENCES "UserJob"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExecutionRun" ADD CONSTRAINT "ExecutionRun_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SourceExecution" ADD CONSTRAINT "SourceExecution_executionRunId_fkey" FOREIGN KEY ("executionRunId") REFERENCES "ExecutionRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PipelineEvent" ADD CONSTRAINT "PipelineEvent_runId_fkey" FOREIGN KEY ("runId") REFERENCES "ExecutionRun"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PipelineEvent" ADD CONSTRAINT "PipelineEvent_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PipelineEvent" ADD CONSTRAINT "PipelineEvent_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserJob" ADD CONSTRAINT "UserJob_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserJob" ADD CONSTRAINT "UserJob_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserJob" ADD CONSTRAINT "UserJob_currentScoreId_fkey" FOREIGN KEY ("currentScoreId") REFERENCES "JobScore"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PostingMatch" ADD CONSTRAINT "PostingMatch_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PostingMatch" ADD CONSTRAINT "PostingMatch_searchQueryId_fkey" FOREIGN KEY ("searchQueryId") REFERENCES "SearchQuery"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApplicationAttempt" ADD CONSTRAINT "ApplicationAttempt_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApplicationAttempt" ADD CONSTRAINT "ApplicationAttempt_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApplyRecipe" ADD CONSTRAINT "ApplyRecipe_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApprovedAnswer" ADD CONSTRAINT "ApprovedAnswer_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserSettings" ADD CONSTRAINT "UserSettings_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Invariants Prisma's schema language cannot express.

-- One active profile per user.
CREATE UNIQUE INDEX "CandidateProfile_userId_single_active"
  ON "CandidateProfile" ("userId")
  WHERE "isActive" = true;

-- At most one queued or running run per user.
CREATE UNIQUE INDEX "ExecutionRun_userId_in_flight"
  ON "ExecutionRun" ("userId")
  WHERE "status" IN ('QUEUED', 'RUNNING');

-- At most one primary posting per Job.
CREATE UNIQUE INDEX "JobPosting_single_primary_per_job"
  ON "JobPosting" ("jobId")
  WHERE "isPrimary" = true;

-- AppSettings holds exactly one row.
ALTER TABLE "AppSettings"
  ADD CONSTRAINT "AppSettings_singleton" CHECK (id = 'singleton');

ALTER TABLE "AppSettings"
  ADD CONSTRAINT "AppSettings_minimumScore_range" CHECK ("minimumScore" >= 0 AND "minimumScore" <= 100);

-- A Job cannot be its own duplicate.
ALTER TABLE "Job"
  ADD CONSTRAINT "Job_not_self_duplicate" CHECK ("potentialDuplicateOfId" IS NULL OR "potentialDuplicateOfId" <> id);

ALTER TABLE "Job"
  ADD CONSTRAINT "Job_score_range" CHECK (score IS NULL OR (score >= 0 AND score <= 100));

ALTER TABLE "JobScore"
  ADD CONSTRAINT "JobScore_score_range" CHECK (score >= 0 AND score <= 100);

-- Notify listeners of every inserted event. Only the id travels: NOTIFY payloads cap at
-- 8000 bytes, so consumers fetch the row.
CREATE FUNCTION "notify_pipeline_event"() RETURNS trigger AS $$
BEGIN
  PERFORM pg_notify('pipeline_events', NEW."id");
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "PipelineEvent_notify"
AFTER INSERT ON "PipelineEvent"
FOR EACH ROW EXECUTE FUNCTION "notify_pipeline_event"();
