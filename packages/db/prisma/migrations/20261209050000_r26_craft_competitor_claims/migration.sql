-- R26-B craft / competitor / claims / revenue-truth schema.
-- Synthesis Rank 7, R25F-01..04. Hand-written to Prisma naming
-- conventions (prisma engine binary unavailable in this environment:
-- format/validate NOT-RUN, ECONNRESET fetching engine — coordinator
-- must run prisma validate + migrate diff before deploy).
-- Enum ADD VALUE runs before BEGIN: PG12+ forbids USING a new enum
-- value in the transaction that adds it; nothing below uses them.
ALTER TYPE "SpecialistType" ADD VALUE IF NOT EXISTS 'FINANCE_OPS';
ALTER TYPE "ConnectionType" ADD VALUE IF NOT EXISTS 'GOOGLE_BUSINESS_PROFILE';
ALTER TYPE "ConnectionType" ADD VALUE IF NOT EXISTS 'SEARCH_CONSOLE';
ALTER TYPE "ConnectionType" ADD VALUE IF NOT EXISTS 'INSTAGRAM';
ALTER TYPE "ConnectionType" ADD VALUE IF NOT EXISTS 'WEBSITE';
ALTER TYPE "ConnectionType" ADD VALUE IF NOT EXISTS 'STORE_ORDERS';
ALTER TYPE "ConnectionType" ADD VALUE IF NOT EXISTS 'CRM_ADMISSIONS';

BEGIN;

CREATE TYPE "CraftStatus" AS ENUM ('DRAFT', 'SCHEDULED', 'ACTIVE', 'PAUSED', 'DONE', 'ARCHIVED');
CREATE TYPE "AdPlatform" AS ENUM ('META', 'GOOGLE', 'OTHER');
CREATE TYPE "CompetitorObservationSource" AS ENUM ('MANUAL_PUBLIC_PAGE', 'MANUAL_IN_PERSON', 'MANUAL_CLIENT_REPORTED', 'MANUAL_OTHER');
CREATE TYPE "ClaimType" AS ENUM ('TREATMENT', 'TRANSFORMATION', 'RESULTS_PLACEMENT', 'PRICE_OFFER', 'STARTING_PRICE', 'GENERAL');
CREATE TYPE "ClaimStatus" AS ENUM ('DRAFT', 'PENDING_REVIEW', 'APPROVED', 'REJECTED', 'EXPIRED');
CREATE TYPE "ReconciliationKind" AS ENUM ('STORE_VS_ADS', 'CRM_ADMISSIONS_VS_ADS', 'GBP_VS_CALLS', 'OTHER');
CREATE TYPE "ReconciliationStatus" AS ENUM ('NOT_CONNECTED', 'PENDING', 'OK', 'VARIANCE_FLAGGED');

CREATE TABLE "MemberSpecialistType" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "specialistType" "SpecialistType" NOT NULL,
    "isPrimary" BOOLEAN NOT NULL DEFAULT false,
    "assignedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "MemberSpecialistType_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "KeywordSet" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "keywords" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "intent" TEXT NOT NULL,
    "targetUrl" TEXT,
    "locale" TEXT,
    "status" "CraftStatus" NOT NULL DEFAULT 'DRAFT',
    "ownerId" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "KeywordSet_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AdCampaign" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "platform" "AdPlatform" NOT NULL,
    "objective" TEXT NOT NULL,
    "dailyBudgetPaise" INTEGER,
    "externalId" TEXT,
    "startsAt" TIMESTAMP(3),
    "endsAt" TIMESTAMP(3),
    "status" "CraftStatus" NOT NULL DEFAULT 'DRAFT',
    "ownerId" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AdCampaign_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ContentCalendarItem" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "publishAt" TIMESTAMP(3) NOT NULL,
    "status" "CraftStatus" NOT NULL DEFAULT 'DRAFT',
    "approvalId" TEXT,
    "claimId" TEXT,
    "ownerId" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ContentCalendarItem_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Shoot" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "scheduledAt" TIMESTAMP(3) NOT NULL,
    "location" TEXT NOT NULL,
    "consentConfirmed" BOOLEAN NOT NULL DEFAULT false,
    "status" "CraftStatus" NOT NULL DEFAULT 'SCHEDULED',
    "ownerId" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Shoot_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "WebsitePageTask" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "changeSummary" TEXT,
    "status" "CraftStatus" NOT NULL DEFAULT 'DRAFT',
    "ownerId" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "WebsitePageTask_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "PodcastEpisode" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "guestOrTopic" TEXT NOT NULL,
    "recordAt" TIMESTAMP(3),
    "publishAt" TIMESTAMP(3),
    "status" "CraftStatus" NOT NULL DEFAULT 'DRAFT',
    "ownerId" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "PodcastEpisode_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "WhatsAppTemplateSlot" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "templateName" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "language" TEXT NOT NULL,
    "flowName" TEXT,
    "providerStatus" TEXT NOT NULL DEFAULT 'NOT_SUBMITTED',
    "status" "CraftStatus" NOT NULL DEFAULT 'DRAFT',
    "ownerId" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "WhatsAppTemplateSlot_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Competitor" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "websiteUrl" TEXT,
    "locationLabel" TEXT,
    "internalNotes" TEXT,
    "clientVisible" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Competitor_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CompetitorObservation" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "competitorId" TEXT NOT NULL,
    "source" "CompetitorObservationSource" NOT NULL,
    "sourceLabel" TEXT NOT NULL,
    "observedAt" TIMESTAMP(3) NOT NULL,
    "observedById" TEXT,
    "summary" TEXT NOT NULL,
    "pricePaise" INTEGER,
    "offerText" TEXT,
    "clientVisible" BOOLEAN NOT NULL DEFAULT false,
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CompetitorObservation_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Claim" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "claimType" "ClaimType" NOT NULL,
    "claimText" TEXT NOT NULL,
    "evidenceUrl" TEXT,
    "evidenceNote" TEXT,
    "disclaimer" TEXT,
    "validFrom" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "status" "ClaimStatus" NOT NULL DEFAULT 'DRAFT',
    "makerId" TEXT NOT NULL,
    "ownerId" TEXT,
    "secondReviewerId" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Claim_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ReconciliationRun" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "kind" "ReconciliationKind" NOT NULL,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "leftSource" TEXT NOT NULL,
    "rightSource" TEXT NOT NULL,
    "leftValuePaise" BIGINT,
    "rightValuePaise" BIGINT,
    "variancePct" DECIMAL(8,2),
    "thresholdPct" DECIMAL(8,2) NOT NULL DEFAULT 10,
    "status" "ReconciliationStatus" NOT NULL DEFAULT 'NOT_CONNECTED',
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ReconciliationRun_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "MemberSpecialistType_userId_specialistType_key" ON "MemberSpecialistType"("userId", "specialistType");
CREATE INDEX "MemberSpecialistType_specialistType_idx" ON "MemberSpecialistType"("specialistType");
CREATE UNIQUE INDEX "KeywordSet_tenantId_id_key" ON "KeywordSet"("tenantId", "id");
CREATE UNIQUE INDEX "AdCampaign_tenantId_id_key" ON "AdCampaign"("tenantId", "id");
CREATE UNIQUE INDEX "ContentCalendarItem_tenantId_id_key" ON "ContentCalendarItem"("tenantId", "id");
CREATE UNIQUE INDEX "Shoot_tenantId_id_key" ON "Shoot"("tenantId", "id");
CREATE UNIQUE INDEX "WebsitePageTask_tenantId_id_key" ON "WebsitePageTask"("tenantId", "id");
CREATE UNIQUE INDEX "PodcastEpisode_tenantId_id_key" ON "PodcastEpisode"("tenantId", "id");
CREATE UNIQUE INDEX "WhatsAppTemplateSlot_tenantId_id_key" ON "WhatsAppTemplateSlot"("tenantId", "id");
CREATE UNIQUE INDEX "Competitor_tenantId_id_key" ON "Competitor"("tenantId", "id");
CREATE UNIQUE INDEX "CompetitorObservation_tenantId_id_key" ON "CompetitorObservation"("tenantId", "id");
CREATE UNIQUE INDEX "Claim_tenantId_id_key" ON "Claim"("tenantId", "id");
CREATE UNIQUE INDEX "ReconciliationRun_tenantId_id_key" ON "ReconciliationRun"("tenantId", "id");
CREATE INDEX "KeywordSet_tenantId_status_idx" ON "KeywordSet"("tenantId", "status");
CREATE INDEX "AdCampaign_tenantId_status_idx" ON "AdCampaign"("tenantId", "status");
CREATE INDEX "ContentCalendarItem_tenantId_publishAt_idx" ON "ContentCalendarItem"("tenantId", "publishAt");
CREATE INDEX "ContentCalendarItem_tenantId_status_idx" ON "ContentCalendarItem"("tenantId", "status");
CREATE INDEX "Shoot_tenantId_scheduledAt_idx" ON "Shoot"("tenantId", "scheduledAt");
CREATE INDEX "WebsitePageTask_tenantId_status_idx" ON "WebsitePageTask"("tenantId", "status");
CREATE INDEX "PodcastEpisode_tenantId_status_idx" ON "PodcastEpisode"("tenantId", "status");
CREATE UNIQUE INDEX "WhatsAppTemplateSlot_tenantId_templateName_language_key" ON "WhatsAppTemplateSlot"("tenantId", "templateName", "language");
CREATE INDEX "WhatsAppTemplateSlot_tenantId_status_idx" ON "WhatsAppTemplateSlot"("tenantId", "status");
CREATE INDEX "Competitor_tenantId_idx" ON "Competitor"("tenantId");
CREATE INDEX "CompetitorObservation_tenantId_competitorId_observedAt_idx" ON "CompetitorObservation"("tenantId", "competitorId", "observedAt");
CREATE INDEX "Claim_tenantId_status_expiresAt_idx" ON "Claim"("tenantId", "status", "expiresAt");
CREATE INDEX "ReconciliationRun_tenantId_kind_periodStart_idx" ON "ReconciliationRun"("tenantId", "kind", "periodStart");
-- Exactly one primary craft per member (Prisma cannot express partial unique).
CREATE UNIQUE INDEX "MemberSpecialistType_one_primary_key" ON "MemberSpecialistType"("userId") WHERE "isPrimary";

ALTER TABLE "MemberSpecialistType" ADD CONSTRAINT "MemberSpecialistType_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MemberSpecialistType" ADD CONSTRAINT "MemberSpecialistType_assignedById_fkey" FOREIGN KEY ("assignedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "KeywordSet" ADD CONSTRAINT "KeywordSet_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AdCampaign" ADD CONSTRAINT "AdCampaign_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ContentCalendarItem" ADD CONSTRAINT "ContentCalendarItem_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Shoot" ADD CONSTRAINT "Shoot_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "WebsitePageTask" ADD CONSTRAINT "WebsitePageTask_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PodcastEpisode" ADD CONSTRAINT "PodcastEpisode_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "WhatsAppTemplateSlot" ADD CONSTRAINT "WhatsAppTemplateSlot_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Competitor" ADD CONSTRAINT "Competitor_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CompetitorObservation" ADD CONSTRAINT "CompetitorObservation_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Claim" ADD CONSTRAINT "Claim_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ReconciliationRun" ADD CONSTRAINT "ReconciliationRun_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "KeywordSet" ADD CONSTRAINT "KeywordSet_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "AdCampaign" ADD CONSTRAINT "AdCampaign_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ContentCalendarItem" ADD CONSTRAINT "ContentCalendarItem_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Shoot" ADD CONSTRAINT "Shoot_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "WebsitePageTask" ADD CONSTRAINT "WebsitePageTask_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PodcastEpisode" ADD CONSTRAINT "PodcastEpisode_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "WhatsAppTemplateSlot" ADD CONSTRAINT "WhatsAppTemplateSlot_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ContentCalendarItem" ADD CONSTRAINT "ContentCalendarItem_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "Claim"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CompetitorObservation" ADD CONSTRAINT "CompetitorObservation_competitorId_fkey" FOREIGN KEY ("competitorId") REFERENCES "Competitor"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CompetitorObservation" ADD CONSTRAINT "CompetitorObservation_observedById_fkey" FOREIGN KEY ("observedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Claim" ADD CONSTRAINT "Claim_makerId_fkey" FOREIGN KEY ("makerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Claim" ADD CONSTRAINT "Claim_secondReviewerId_fkey" FOREIGN KEY ("secondReviewerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Integrity CHECKs Prisma cannot express (mirror apps/api/src/craft).
ALTER TABLE "AdCampaign" ADD CONSTRAINT "AdCampaign_budget_nonneg" CHECK ("dailyBudgetPaise" IS NULL OR "dailyBudgetPaise" >= 0);
ALTER TABLE "AdCampaign" ADD CONSTRAINT "AdCampaign_window" CHECK ("endsAt" IS NULL OR "startsAt" IS NULL OR "endsAt" > "startsAt");
ALTER TABLE "CompetitorObservation" ADD CONSTRAINT "CompetitorObservation_price_nonneg" CHECK ("pricePaise" IS NULL OR "pricePaise" >= 0);
ALTER TABLE "Claim" ADD CONSTRAINT "Claim_reviewer_not_maker" CHECK ("secondReviewerId" IS NULL OR "secondReviewerId" <> "makerId");
ALTER TABLE "Claim" ADD CONSTRAINT "Claim_reviewer_not_owner" CHECK ("secondReviewerId" IS NULL OR "ownerId" IS NULL OR "secondReviewerId" <> "ownerId");
ALTER TABLE "Claim" ADD CONSTRAINT "Claim_window" CHECK ("validFrom" IS NULL OR "expiresAt" > "validFrom");
ALTER TABLE "ReconciliationRun" ADD CONSTRAINT "ReconciliationRun_period" CHECK ("periodEnd" > "periodStart");
ALTER TABLE "ReconciliationRun" ADD CONSTRAINT "ReconciliationRun_threshold" CHECK ("thresholdPct" > 0);

-- KPI provenance labels on the normalised metrics store (R25F-03/10).
ALTER TABLE "MetricSnapshot" ADD COLUMN "kpiSlot" TEXT;
ALTER TABLE "MetricSnapshot" ADD COLUMN "sourceLabel" TEXT;
ALTER TABLE "MetricSnapshot" ADD COLUMN "cohortLabel" TEXT;

-- Backfill multi-hat join from the legacy single column (primary).
INSERT INTO "MemberSpecialistType" ("id", "userId", "specialistType", "isPrimary", "createdAt", "updatedAt")
SELECT gen_random_uuid()::text, u.id, u."specialistType", true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "User" u WHERE u."specialistType" IS NOT NULL
ON CONFLICT ("userId", "specialistType") DO NOTHING;

-- RLS: enable + force, verb-split policies (Run15/16 pattern).
ALTER TABLE "MemberSpecialistType" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "MemberSpecialistType" FORCE ROW LEVEL SECURITY;
ALTER TABLE "KeywordSet" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "KeywordSet" FORCE ROW LEVEL SECURITY;
ALTER TABLE "AdCampaign" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "AdCampaign" FORCE ROW LEVEL SECURITY;
ALTER TABLE "ContentCalendarItem" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ContentCalendarItem" FORCE ROW LEVEL SECURITY;
ALTER TABLE "Shoot" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Shoot" FORCE ROW LEVEL SECURITY;
ALTER TABLE "WebsitePageTask" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "WebsitePageTask" FORCE ROW LEVEL SECURITY;
ALTER TABLE "PodcastEpisode" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PodcastEpisode" FORCE ROW LEVEL SECURITY;
ALTER TABLE "WhatsAppTemplateSlot" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "WhatsAppTemplateSlot" FORCE ROW LEVEL SECURITY;
ALTER TABLE "Competitor" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Competitor" FORCE ROW LEVEL SECURITY;
ALTER TABLE "CompetitorObservation" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "CompetitorObservation" FORCE ROW LEVEL SECURITY;
ALTER TABLE "Claim" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Claim" FORCE ROW LEVEL SECURITY;
ALTER TABLE "ReconciliationRun" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ReconciliationRun" FORCE ROW LEVEL SECURITY;
REVOKE ALL ON "MemberSpecialistType", "KeywordSet", "AdCampaign", "ContentCalendarItem", "Shoot", "WebsitePageTask", "PodcastEpisode", "WhatsAppTemplateSlot", "Competitor", "CompetitorObservation", "Claim", "ReconciliationRun" FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON "MemberSpecialistType", "KeywordSet", "AdCampaign", "ContentCalendarItem", "Shoot", "WebsitePageTask", "PodcastEpisode", "WhatsAppTemplateSlot", "Competitor", "CompetitorObservation", "Claim", "ReconciliationRun" TO agency_app;

CREATE POLICY "MemberSpecialistType_select" ON "MemberSpecialistType" FOR SELECT USING (app_agency_wide() OR "userId" = app_user_id());
CREATE POLICY "MemberSpecialistType_insert" ON "MemberSpecialistType" FOR INSERT WITH CHECK (app_sa());
CREATE POLICY "MemberSpecialistType_update" ON "MemberSpecialistType" FOR UPDATE USING (app_sa()) WITH CHECK (app_sa());
CREATE POLICY "MemberSpecialistType_delete" ON "MemberSpecialistType" FOR DELETE USING (app_sa());
-- KeywordSet: agency-internal (budget/template state never client-visible).
CREATE POLICY "KeywordSet_select" ON "KeywordSet" FOR SELECT USING (app_agency_wide() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM'));
CREATE POLICY "KeywordSet_insert" ON "KeywordSet" FOR INSERT WITH CHECK (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM'));
CREATE POLICY "KeywordSet_update" ON "KeywordSet" FOR UPDATE USING (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM')) WITH CHECK (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM'));
CREATE POLICY "KeywordSet_delete" ON "KeywordSet" FOR DELETE USING (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER'));
-- AdCampaign: agency-internal (budget/template state never client-visible).
CREATE POLICY "AdCampaign_select" ON "AdCampaign" FOR SELECT USING (app_agency_wide() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM'));
CREATE POLICY "AdCampaign_insert" ON "AdCampaign" FOR INSERT WITH CHECK (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM'));
CREATE POLICY "AdCampaign_update" ON "AdCampaign" FOR UPDATE USING (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM')) WITH CHECK (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM'));
CREATE POLICY "AdCampaign_delete" ON "AdCampaign" FOR DELETE USING (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER'));
-- WhatsAppTemplateSlot: agency-internal (budget/template state never client-visible).
CREATE POLICY "WhatsAppTemplateSlot_select" ON "WhatsAppTemplateSlot" FOR SELECT USING (app_agency_wide() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM'));
CREATE POLICY "WhatsAppTemplateSlot_insert" ON "WhatsAppTemplateSlot" FOR INSERT WITH CHECK (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM'));
CREATE POLICY "WhatsAppTemplateSlot_update" ON "WhatsAppTemplateSlot" FOR UPDATE USING (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM')) WITH CHECK (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM'));
CREATE POLICY "WhatsAppTemplateSlot_delete" ON "WhatsAppTemplateSlot" FOR DELETE USING (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER'));
-- ContentCalendarItem: client reads own tenant; staff write.
CREATE POLICY "ContentCalendarItem_select" ON "ContentCalendarItem" FOR SELECT USING (app_agency_wide() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM', 'CLIENT'));
CREATE POLICY "ContentCalendarItem_insert" ON "ContentCalendarItem" FOR INSERT WITH CHECK (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM'));
CREATE POLICY "ContentCalendarItem_update" ON "ContentCalendarItem" FOR UPDATE USING (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM')) WITH CHECK (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM'));
CREATE POLICY "ContentCalendarItem_delete" ON "ContentCalendarItem" FOR DELETE USING (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER'));
-- Shoot: client reads own tenant; staff write.
CREATE POLICY "Shoot_select" ON "Shoot" FOR SELECT USING (app_agency_wide() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM', 'CLIENT'));
CREATE POLICY "Shoot_insert" ON "Shoot" FOR INSERT WITH CHECK (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM'));
CREATE POLICY "Shoot_update" ON "Shoot" FOR UPDATE USING (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM')) WITH CHECK (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM'));
CREATE POLICY "Shoot_delete" ON "Shoot" FOR DELETE USING (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER'));
-- WebsitePageTask: client reads own tenant; staff write.
CREATE POLICY "WebsitePageTask_select" ON "WebsitePageTask" FOR SELECT USING (app_agency_wide() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM', 'CLIENT'));
CREATE POLICY "WebsitePageTask_insert" ON "WebsitePageTask" FOR INSERT WITH CHECK (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM'));
CREATE POLICY "WebsitePageTask_update" ON "WebsitePageTask" FOR UPDATE USING (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM')) WITH CHECK (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM'));
CREATE POLICY "WebsitePageTask_delete" ON "WebsitePageTask" FOR DELETE USING (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER'));
-- PodcastEpisode: client reads own tenant; staff write.
CREATE POLICY "PodcastEpisode_select" ON "PodcastEpisode" FOR SELECT USING (app_agency_wide() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM', 'CLIENT'));
CREATE POLICY "PodcastEpisode_insert" ON "PodcastEpisode" FOR INSERT WITH CHECK (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM'));
CREATE POLICY "PodcastEpisode_update" ON "PodcastEpisode" FOR UPDATE USING (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM')) WITH CHECK (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM'));
CREATE POLICY "PodcastEpisode_delete" ON "PodcastEpisode" FOR DELETE USING (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER'));
-- Competitor: client sees only rows flagged clientVisible (projection strips internalNotes).
CREATE POLICY "Competitor_select" ON "Competitor" FOR SELECT USING (app_agency_wide() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM') OR (app_tenant_role("tenantId", 'CLIENT') AND "clientVisible"));
CREATE POLICY "Competitor_insert" ON "Competitor" FOR INSERT WITH CHECK (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM'));
CREATE POLICY "Competitor_update" ON "Competitor" FOR UPDATE USING (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM')) WITH CHECK (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM'));
CREATE POLICY "Competitor_delete" ON "Competitor" FOR DELETE USING (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER'));
CREATE POLICY "CompetitorObservation_select" ON "CompetitorObservation" FOR SELECT USING (app_agency_wide() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM') OR (app_tenant_role("tenantId", 'CLIENT') AND "clientVisible" AND EXISTS (SELECT 1 FROM "Competitor" c WHERE c.id = "competitorId" AND c."clientVisible")));
CREATE POLICY "CompetitorObservation_insert" ON "CompetitorObservation" FOR INSERT WITH CHECK (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM'));
CREATE POLICY "CompetitorObservation_update" ON "CompetitorObservation" FOR UPDATE USING (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM')) WITH CHECK (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM'));
CREATE POLICY "CompetitorObservation_delete" ON "CompetitorObservation" FOR DELETE USING (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER'));
-- Claim: client reads own-tenant claims (owner approval); staff write.
CREATE POLICY "Claim_select" ON "Claim" FOR SELECT USING (app_agency_wide() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM', 'CLIENT'));
CREATE POLICY "Claim_insert" ON "Claim" FOR INSERT WITH CHECK (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM'));
CREATE POLICY "Claim_update" ON "Claim" FOR UPDATE USING (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM')) WITH CHECK (app_agency_admin() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER', 'TEAM'));
CREATE POLICY "Claim_delete" ON "Claim" FOR DELETE USING (app_sa());
-- ReconciliationRun: money-adjacent — SA/Auditor/AM read, SA write, Admin/Team/Client nothing.
CREATE POLICY "ReconciliationRun_select" ON "ReconciliationRun" FOR SELECT USING (app_sa() OR app_auditor() OR app_tenant_role("tenantId", 'ACCOUNT_MANAGER'));
CREATE POLICY "ReconciliationRun_insert" ON "ReconciliationRun" FOR INSERT WITH CHECK (app_sa());
CREATE POLICY "ReconciliationRun_update" ON "ReconciliationRun" FOR UPDATE USING (app_sa()) WITH CHECK (app_sa());
CREATE POLICY "ReconciliationRun_delete" ON "ReconciliationRun" FOR DELETE USING (app_sa());

COMMIT;
