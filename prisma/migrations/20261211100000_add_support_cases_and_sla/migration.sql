-- Support cases with SLA clocks, skill-based queues, SLA policies and case notes.
-- The migration is additive: new enums and tables only. Existing tables are untouched
-- apart from new foreign keys pointing at "workspaces", so no backfill is required.

CREATE TYPE "CasePriority" AS ENUM ('URGENT', 'HIGH', 'NORMAL', 'LOW');
CREATE TYPE "CaseStatus" AS ENUM ('NEW', 'OPEN', 'PENDING_CUSTOMER', 'ON_HOLD', 'RESOLVED', 'CLOSED');
CREATE TYPE "CaseNoteVisibility" AS ENUM ('INTERNAL', 'PUBLIC');

CREATE TABLE "support_queues" (
  "id" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "skills" TEXT[],
  "isDefault" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "support_queues_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "sla_policies" (
  "id" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "priority" "CasePriority" NOT NULL,
  "firstResponseMinutes" INTEGER NOT NULL,
  "resolutionMinutes" INTEGER NOT NULL,
  "atRiskPercent" INTEGER NOT NULL DEFAULT 80,
  "timeZone" TEXT NOT NULL,
  "businessHours" JSONB NOT NULL,
  "holidays" TEXT[],
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "sla_policies_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "support_cases" (
  "id" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "reference" TEXT NOT NULL,
  "subject" TEXT NOT NULL,
  "description" TEXT,
  "status" "CaseStatus" NOT NULL DEFAULT 'NEW',
  "priority" "CasePriority" NOT NULL DEFAULT 'NORMAL',
  "priorityReasons" TEXT[],
  "channel" TEXT,
  "tags" TEXT[],
  "contactId" TEXT,
  "conversationId" TEXT,
  "queueId" TEXT,
  "routingReason" TEXT,
  "assigneeId" TEXT,
  "slaPolicyId" TEXT,
  "firstResponseDueAt" TIMESTAMP(3),
  "resolutionDueAt" TIMESTAMP(3),
  "firstRespondedAt" TIMESTAMP(3),
  "resolvedAt" TIMESTAMP(3),
  "closedAt" TIMESTAMP(3),
  "pausedAt" TIMESTAMP(3),
  "firstResponseBreachedAt" TIMESTAMP(3),
  "resolutionBreachedAt" TIMESTAMP(3),
  "reopenCount" INTEGER NOT NULL DEFAULT 0,
  "csatScore" INTEGER,
  "csatComment" TEXT,
  "csatRecordedAt" TIMESTAMP(3),
  "createdById" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "support_cases_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "support_cases_csatScore_check" CHECK ("csatScore" IS NULL OR "csatScore" BETWEEN 1 AND 5)
);

CREATE TABLE "case_notes" (
  "id" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "caseId" TEXT NOT NULL,
  "authorId" TEXT,
  "visibility" "CaseNoteVisibility" NOT NULL DEFAULT 'INTERNAL',
  "body" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "case_notes_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "support_queues_workspaceId_name_key" ON "support_queues"("workspaceId", "name");
CREATE INDEX "support_queues_workspaceId_idx" ON "support_queues"("workspaceId");

CREATE UNIQUE INDEX "sla_policies_workspaceId_name_key" ON "sla_policies"("workspaceId", "name");
CREATE INDEX "sla_policies_workspaceId_priority_active_idx" ON "sla_policies"("workspaceId", "priority", "active");

CREATE UNIQUE INDEX "support_cases_workspaceId_reference_key" ON "support_cases"("workspaceId", "reference");
CREATE INDEX "support_cases_workspaceId_status_priority_idx" ON "support_cases"("workspaceId", "status", "priority");
CREATE INDEX "support_cases_workspaceId_assigneeId_status_idx" ON "support_cases"("workspaceId", "assigneeId", "status");
CREATE INDEX "support_cases_workspaceId_queueId_status_idx" ON "support_cases"("workspaceId", "queueId", "status");
CREATE INDEX "support_cases_status_firstResponseDueAt_idx" ON "support_cases"("status", "firstResponseDueAt");
CREATE INDEX "support_cases_status_resolutionDueAt_idx" ON "support_cases"("status", "resolutionDueAt");
CREATE INDEX "support_cases_workspaceId_conversationId_idx" ON "support_cases"("workspaceId", "conversationId");

CREATE INDEX "case_notes_workspaceId_caseId_createdAt_idx" ON "case_notes"("workspaceId", "caseId", "createdAt");

ALTER TABLE "support_queues" ADD CONSTRAINT "support_queues_workspaceId_fkey"
  FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "sla_policies" ADD CONSTRAINT "sla_policies_workspaceId_fkey"
  FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "support_cases" ADD CONSTRAINT "support_cases_workspaceId_fkey"
  FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "support_cases" ADD CONSTRAINT "support_cases_queueId_fkey"
  FOREIGN KEY ("queueId") REFERENCES "support_queues"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "support_cases" ADD CONSTRAINT "support_cases_slaPolicyId_fkey"
  FOREIGN KEY ("slaPolicyId") REFERENCES "sla_policies"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "case_notes" ADD CONSTRAINT "case_notes_workspaceId_fkey"
  FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "case_notes" ADD CONSTRAINT "case_notes_caseId_fkey"
  FOREIGN KEY ("caseId") REFERENCES "support_cases"("id") ON DELETE CASCADE ON UPDATE CASCADE;
