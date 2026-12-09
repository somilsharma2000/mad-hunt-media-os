#!/usr/bin/env node
// Run 16 Worker B — Database/RLS proof harness (local dummy data only).
//
// What this proves, and what it does not:
//  - Applies ALL migrations (foundation, auth-bootstrap, Run15 RLS
//    hardening, Run16 canonical models + canonical RLS for all 54
//    tables, Run16 Loop2 auth-handoff RLS), in order, to a real
//    PostgreSQL. Run15 checks retained verbatim; R16-* checks cover
//    the 20 new tables (money/draft/
//    internal-message/Admin/AM/Team/Client/Auditor/webhook laws,
//    composite FKs, check constraints, partial unique indexes);
//    AUTH-* checks cover the actor-self auth handoff (back-channel
//    logout RevokedSession/watermark writes, break-glass holder
//    self-SELECT, AuditLog actor INSERT ... RETURNING) with negative
//    fixtures for escalation/un-revoke attempts.
//    (PGlite = PostgreSQL compiled to WASM, already present in
//    node_modules as a Prisma dev dependency; no Docker/psql needed).
//  - Seeds dummy fixtures as the DB owner/superuser (that role bypasses
//    RLS by design — that is exactly why the app must never use it).
//  - Runs every isolation check as the non-superuser, NOBYPASSRLS
//    `agency_app` role (SET LOCAL ROLE) with the same transaction-local
//    GUCs apps/api/src/tenancy/tenant.prisma.ts sets
//    (withTenant / withAgencyScope / withAuthBootstrap / withActorScope /
//    withWebhookScope), each check in its own rolled-back transaction.
//  - A check FAILs when the observed behaviour breaks the stated role law
//    (Admin zero money, Client own+published only, AM/Team assigned only,
//    integrations SA only, audit append-only, ...). FAIL = leak/gap found,
//    printed with the observed row count. Exit code 1 if any FAIL.
//  - It does NOT prove: Prisma client generation, Keycloak, the Nest app,
//    connection pooling, or a networked Postgres 18 deployment. PGlite is
//    PostgreSQL 17.x WASM, single-connection. Re-run against docker
//    postgres:18.6 (scripts/db/README-run15.md) before any production claim.
//
// Usage:  node scripts/db/run16-rls-proof.mjs [--json]
// Env:    PGLITE_PATH=/abs/path/to/@electric-sql/pglite/dist/index.js
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const jsonOut = process.argv.includes("--json");

async function loadPGlite() {
  if (process.env.PGLITE_PATH) {
    return (await import(pathToFileURL(process.env.PGLITE_PATH).href)).PGlite;
  }
  try {
    return (await import("@electric-sql/pglite")).PGlite;
  } catch { /* not a direct dependency — fall through to pnpm store scan */ }
  const store = join(repoRoot, "node_modules", ".pnpm");
  if (existsSync(store)) {
    const hit = readdirSync(store)
      .filter((d) => d.startsWith("@electric-sql+pglite@"))
      .sort()
      .at(-1);
    if (hit) {
      const entry = join(store, hit, "node_modules", "@electric-sql", "pglite", "dist", "index.js");
      if (existsSync(entry)) return (await import(pathToFileURL(entry).href)).PGlite;
    }
  }
  throw new Error(
    "PGlite not found. Install @electric-sql/pglite as a devDependency, " +
    "set PGLITE_PATH, or use the docker runbook in scripts/db/README-run15.md",
  );
}

// Dummy fixture ids (UUID-shaped: app_tenant_id() rejects anything else).
const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"; // tenant A
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"; // tenant B
const U = {
  sa:     "00000000-0000-4000-8000-000000000001",
  admin:  "00000000-0000-4000-8000-000000000002",
  am:     "00000000-0000-4000-8000-000000000003", // assigned tenant A only
  team:   "00000000-0000-4000-8000-000000000004", // assigned tenant A only
  team2:  "00000000-0000-4000-8000-000000000005", // assigned tenant B only
  clientA:"00000000-0000-4000-8000-000000000006", // CLIENT OWNER tenant A
  clientAStaff: "00000000-0000-4000-8000-000000000007", // CLIENT STAFF tenant A
  clientB:"00000000-0000-4000-8000-000000000008", // CLIENT OWNER tenant B
  auditor:"00000000-0000-4000-8000-000000000009",
};
const ID = {
  projA: "10000000-0000-4000-8000-000000000001",
  projB: "10000000-0000-4000-8000-000000000002",
  taskA: "10000000-0000-4000-8000-000000000003",
  taskB: "10000000-0000-4000-8000-000000000004",
  invA:  "10000000-0000-4000-8000-000000000005",
  invB:  "10000000-0000-4000-8000-000000000006",
  repDraftA: "10000000-0000-4000-8000-000000000007",
  repPubA:   "10000000-0000-4000-8000-000000000008",
  repDraftB: "10000000-0000-4000-8000-000000000009",
  connA: "10000000-0000-4000-8000-000000000010",
  contractA: "10000000-0000-4000-8000-000000000011",
  healthA: "10000000-0000-4000-8000-000000000012",
  auditA: "10000000-0000-4000-8000-000000000013",
  threadA: "10000000-0000-4000-8000-000000000014",
  vaultA: "10000000-0000-4000-8000-000000000015",
  notifSa: "10000000-0000-4000-8000-000000000016",
  notifClientA: "10000000-0000-4000-8000-000000000017",
  grantAm: "10000000-0000-4000-8000-000000000018",
  assignAmA: "10000000-0000-4000-8000-000000000019",
  assignTeamA: "10000000-0000-4000-8000-000000000020",
  revokedTeam: "10000000-0000-4000-8000-000000000021",
  bgGrant: "10000000-0000-4000-8000-000000000022",
  dunningA: "10000000-0000-4000-8000-000000000023",
};
const NOW = "2026-12-08T00:00:00Z";

const SEED = `
INSERT INTO "Tenant" (id,"legalName","brandName","updatedAt") VALUES
  ('${A}','Dummy A Pvt Ltd','Dummy A','${NOW}'),
  ('${B}','Dummy B Pvt Ltd','Dummy B','${NOW}');
INSERT INTO "User" (id,"keycloakId",email,"displayName",role,"tenantId","contactType","updatedAt") VALUES
  ('${U.sa}','kc-sa','sa@dummy.invalid','Dummy SA','SUPER_ADMIN',NULL,NULL,'${NOW}'),
  ('${U.admin}','kc-admin','admin@dummy.invalid','Dummy Admin','ADMIN',NULL,NULL,'${NOW}'),
  ('${U.am}','kc-am','am@dummy.invalid','Dummy AM','ACCOUNT_MANAGER',NULL,NULL,'${NOW}'),
  ('${U.team}','kc-team','team@dummy.invalid','Dummy Team','TEAM',NULL,NULL,'${NOW}'),
  ('${U.team2}','kc-team2','team2@dummy.invalid','Dummy Team2','TEAM',NULL,NULL,'${NOW}'),
  ('${U.clientA}','kc-client-a','clienta@dummy.invalid','Dummy Client A','CLIENT','${A}','OWNER','${NOW}'),
  ('${U.clientAStaff}','kc-client-a-staff','clientastaff@dummy.invalid','Dummy Client A Staff','CLIENT','${A}','STAFF','${NOW}'),
  ('${U.clientB}','kc-client-b','clientb@dummy.invalid','Dummy Client B','CLIENT','${B}','OWNER','${NOW}'),
  ('${U.auditor}','kc-auditor','auditor@dummy.invalid','Dummy Auditor','AUDITOR',NULL,NULL,'${NOW}');
INSERT INTO "Project" (id,"tenantId",name,"updatedAt") VALUES
  ('${ID.projA}','${A}','Dummy Project A','${NOW}'),
  ('${ID.projB}','${B}','Dummy Project B','${NOW}');
INSERT INTO "Task" (id,"tenantId","projectId",title,"briefInternal","updatedAt") VALUES
  ('${ID.taskA}','${A}','${ID.projA}','Dummy Task A','internal brief A','${NOW}'),
  ('${ID.taskB}','${B}','${ID.projB}','Dummy Task B','internal brief B','${NOW}');
INSERT INTO "Invoice" (id,"tenantId",number,"baseAmountPaise","totalPaise",status,"dueDate","updatedAt") VALUES
  ('${ID.invA}','${A}','DUMMY-INV-A',100000,100000,'UNPAID','2026-12-31','${NOW}'),
  ('${ID.invB}','${B}','DUMMY-INV-B',200000,200000,'UNPAID','2026-12-31','${NOW}'),
  ('10000000-0000-4000-8000-000000000024','${A}','DUMMY-INV-A2',50000,50000,'UNPAID','2026-12-31','${NOW}');
INSERT INTO "DunningEvent" (id,"tenantId","invoiceId",day,action) VALUES
  ('${ID.dunningA}','${A}','${ID.invA}',0,'portal');
INSERT INTO "Report" (id,"tenantId",title,status,"publishedAt","periodStart","periodEnd",source,"lastSyncAt",timezone,currency,"updatedAt") VALUES
  ('${ID.repDraftA}','${A}','Dummy Draft A','DRAFT',NULL,'2026-11-01','2026-11-30','dummy','${NOW}','Asia/Kolkata','INR','${NOW}'),
  ('${ID.repPubA}','${A}','Dummy Published A','PUBLISHED','${NOW}','2026-11-01','2026-11-30','dummy','${NOW}','Asia/Kolkata','INR','${NOW}'),
  ('${ID.repDraftB}','${B}','Dummy Draft B','DRAFT',NULL,'2026-11-01','2026-11-30','dummy','${NOW}','Asia/Kolkata','INR','${NOW}');
INSERT INTO "Connection" (id,"tenantId",type,"externalAccountId",state,"updatedAt") VALUES
  ('${ID.connA}','${A}','META','dummy-acct-a','NOT_CONNECTED','${NOW}');
INSERT INTO "Contract" (id,"tenantId","startDate","endDate","updatedAt") VALUES
  ('${ID.contractA}','${A}','2026-01-01','2027-01-01','${NOW}');
INSERT INTO "HealthSnapshot" (id,"tenantId","compositeScore","paymentLatenessDays") VALUES
  ('${ID.healthA}','${A}',72,9);
INSERT INTO "AuditLog" (id,"actorId","tenantId",action) VALUES
  ('${ID.auditA}','${U.sa}','${A}','dummy.action');
INSERT INTO "Thread" (id,"tenantId","scopeType","scopeId",title,"createdById") VALUES
  ('${ID.threadA}','${A}','CLIENT','${A}','Dummy Thread A','${U.am}');
INSERT INTO "VaultDocument" (id,"tenantId",type,title,"createdById","updatedAt") VALUES
  ('${ID.vaultA}','${A}','AGREEMENT','Dummy Agreement A','${U.sa}','${NOW}');
INSERT INTO "Notification" (id,"userId","tenantId",category,channel,title,body,"scheduledFor","dedupeKey") VALUES
  ('${ID.notifSa}','${U.sa}','${A}','INVOICE_DUE','IN_APP','Dummy invoice due','dummy','${NOW}','dummy-notif-sa'),
  ('${ID.notifClientA}','${U.clientA}','${A}','APPROVAL_WAITING','IN_APP','Dummy approval','dummy','${NOW}','dummy-notif-client-a');
INSERT INTO "ClientAssignment" (id,"userId","tenantId","assignedById",reason) VALUES
  ('${ID.assignAmA}','${U.am}','${A}','${U.sa}','dummy'),
  ('${ID.assignTeamA}','${U.team}','${A}','${U.sa}','dummy');
INSERT INTO "PowerGrant" (id,"userId",module,action,"tenantId","grantedById",reason) VALUES
  ('${ID.grantAm}','${U.am}','FINANCE','FINANCE_VIEW','${A}','${U.sa}','dummy');
INSERT INTO "RevokedSession" (id,"userId","sessionId",reason) VALUES
  ('${ID.revokedTeam}','${U.team}','dummy-sid-team','dummy');
UPDATE "User" SET "sessionsRevokedBefore"='${NOW}' WHERE id='${U.team2}';
INSERT INTO "BreakGlassGrant" (id,"holderId","approverId","scopeType","scopeId",reason,"incidentId","expiresAt","createdAt") VALUES
  ('${ID.bgGrant}','${U.admin}','${U.sa}','CLIENT','${A}','dummy incident','DUMMY-1','2026-12-08T12:00:00Z','${NOW}');
INSERT INTO "NotificationPreference" ("userId",category,channel,"updatedAt") VALUES
  ('${U.team}','DUE_SOON','EMAIL','${NOW}');
INSERT INTO "VaultDocument" (id,"tenantId",type,title,"createdById","updatedAt") VALUES
  ('10000000-0000-4000-8000-000000000025','${A}','AGREEMENT','Dummy Granted Agreement A','${U.sa}','${NOW}');
INSERT INTO "VaultAccess" (id,"documentId","userId","grantedById",reason) VALUES
  ('10000000-0000-4000-8000-000000000026','10000000-0000-4000-8000-000000000025','${U.clientA}','${U.sa}','dummy grant');
INSERT INTO "PowerGrant" (id,"userId",module,action,"tenantId","grantedById",reason) VALUES
  ('10000000-0000-4000-8000-000000000027','${U.team2}','REPORTS','VIEW','${B}','${U.sa}','dummy reports grant');

INSERT INTO "Agency" (id,name,"updatedAt") VALUES
  ('20000000-0000-4000-8000-000000000001','Dummy Agency','${NOW}');
INSERT INTO "RoleDefinition" (id,role,label,"updatedAt") VALUES
  ('20000000-0000-4000-8000-000000000002','TEAM','Team','${NOW}');
INSERT INTO "Setting" (id,scope,"agencyId","userId",key,value,"updatedAt") VALUES
  ('20000000-0000-4000-8000-000000000003','AGENCY','20000000-0000-4000-8000-000000000001',NULL,'dummy.threshold','{"v":1}','${NOW}'),
  ('20000000-0000-4000-8000-000000000004','USER',NULL,'${U.team}','dummy.pref','{"v":2}','${NOW}');
INSERT INTO "Proposal" (id,"tenantId",title,status,"amountPaise","updatedAt") VALUES
  ('20000000-0000-4000-8000-000000000005','${A}','Dummy Proposal A sent','SENT',500000,'${NOW}'),
  ('20000000-0000-4000-8000-000000000006','${A}','Dummy Proposal A draft','DRAFT',600000,'${NOW}'),
  ('20000000-0000-4000-8000-000000000007','${B}','Dummy Proposal B sent','SENT',700000,'${NOW}');
INSERT INTO "Retainer" (id,"tenantId","amountPaise","startDate","updatedAt") VALUES
  ('20000000-0000-4000-8000-000000000008','${A}',100000,'2026-01-01','${NOW}'),
  ('20000000-0000-4000-8000-000000000009','${B}',200000,'2026-01-01','${NOW}');
INSERT INTO "CostEntry" (id,"tenantId",category,"amountPaise","incurredAt") VALUES
  ('20000000-0000-4000-8000-000000000010','${A}','TOOLING',1000,'${NOW}'),
  ('20000000-0000-4000-8000-000000000011',NULL,'OTHER',2000,'${NOW}');
INSERT INTO "CreditNote" (id,"tenantId","invoiceId",number,"basePaise","taxPaise","totalPaise",reason,"updatedAt") VALUES
  ('20000000-0000-4000-8000-000000000012','${A}','${ID.invA}','DUMMY-CN-A',1000,180,1180,'dummy','${NOW}');
INSERT INTO "TaxProfile" (id,"ownerType","agencyId","tenantId","updatedAt") VALUES
  ('20000000-0000-4000-8000-000000000013','AGENCY','20000000-0000-4000-8000-000000000001',NULL,'${NOW}'),
  ('20000000-0000-4000-8000-000000000014','CLIENT',NULL,'${A}','${NOW}');
INSERT INTO "ClientContact" (id,"tenantId","userId",name,"contactType","updatedAt") VALUES
  ('20000000-0000-4000-8000-000000000015','${A}','${U.clientA}','Dummy Contact A','OWNER','${NOW}'),
  ('20000000-0000-4000-8000-000000000016','${A}',NULL,'Dummy Contact A2','STAFF','${NOW}');
INSERT INTO "CapacityProfile" (id,"userId","capacityHoursPerWeek","updatedAt") VALUES
  ('20000000-0000-4000-8000-000000000017','${U.team}',40,'${NOW}');
INSERT INTO "LeavePeriod" (id,"userId","startDate","endDate") VALUES
  ('20000000-0000-4000-8000-000000000018','${U.team}','2026-12-20','2026-12-22');
INSERT INTO "Payment" (id,"tenantId","invoiceId",provider,"amountPaise",status,"updatedAt") VALUES
  ('20000000-0000-4000-8000-000000000019','${A}','${ID.invA}','razorpay',100000,'CAPTURED','${NOW}'),
  ('20000000-0000-4000-8000-000000000020','${B}','${ID.invB}','razorpay',200000,'CAPTURED','${NOW}');
INSERT INTO "File" (id,"tenantId","s3Key","displayName","updatedAt") VALUES
  ('20000000-0000-4000-8000-000000000021','${A}','dummy/a','a.png','${NOW}');
INSERT INTO "Approval" (id,"tenantId","fileId","fileVersion","updatedAt") VALUES
  ('20000000-0000-4000-8000-000000000022','${A}','20000000-0000-4000-8000-000000000021',1,'${NOW}');
INSERT INTO "ApprovalVersion" (id,"tenantId","approvalId",version,"submittedById") VALUES
  ('20000000-0000-4000-8000-000000000023','${A}','20000000-0000-4000-8000-000000000022',1,'${U.team}');
INSERT INTO "Ticket" (id,"tenantId",title,"slaDueAt","updatedAt") VALUES
  ('20000000-0000-4000-8000-000000000024','${A}','Dummy Ticket A','2026-12-31','${NOW}'),
  ('20000000-0000-4000-8000-000000000025','${B}','Dummy Ticket B','2026-12-31','${NOW}');
INSERT INTO "TicketMessage" (id,"tenantId","ticketId","authorId",body,visibility) VALUES
  ('20000000-0000-4000-8000-000000000026','${A}','20000000-0000-4000-8000-000000000024','${U.team}','internal note','INTERNAL'),
  ('20000000-0000-4000-8000-000000000027','${A}','20000000-0000-4000-8000-000000000024','${U.team}','client visible','CLIENT');
INSERT INTO "SlaEvent" (id,"tenantId","ticketId",type) VALUES
  ('20000000-0000-4000-8000-000000000028','${A}','20000000-0000-4000-8000-000000000024','START');
INSERT INTO "ReportSection" (id,"tenantId","reportId",kind,title,"sortOrder","updatedAt") VALUES
  ('20000000-0000-4000-8000-000000000029','${A}','${ID.repDraftA}','SUMMARY','draft section',0,'${NOW}'),
  ('20000000-0000-4000-8000-000000000030','${A}','${ID.repPubA}','SUMMARY','published section',0,'${NOW}');
INSERT INTO "MetricSnapshot" (id,"tenantId",platform,metric,date,value) VALUES
  ('20000000-0000-4000-8000-000000000031','${A}','meta','reach','2026-12-01',1234),
  ('20000000-0000-4000-8000-000000000032','${B}','meta','reach','2026-12-01',5678);
INSERT INTO "OutboxEvent" (id,"tenantId","aggregateType","aggregateId","eventType",payload) VALUES
  ('20000000-0000-4000-8000-000000000033','${A}','Invoice','${ID.invA}','invoice.due','{}');
INSERT INTO "WebhookEvent" (id,"tenantId",provider,"externalEventId") VALUES
  ('20000000-0000-4000-8000-000000000034','${A}','razorpay','dummy-evt-1');
INSERT INTO "F120Item" (id,"tenantId",surface,"updatedAt") VALUES
  ('20000000-0000-4000-8000-000000000035','${A}','whatsapp','${NOW}');
`;

// GUC scopes mirroring tenant.prisma.ts exactly.
const base = { "app.tenant_id": "", "app.user_id": "", "app.role": "",
  "app.agency_wide": "false", "app.auth_keycloak_id": "", "app.webhook": "",
  "app.webhook_invoice_id": "" };
const tenantScope = (userId, role, tenantId) =>
  ({ ...base, "app.tenant_id": tenantId, "app.user_id": userId, "app.role": role });
const agencyScope = (userId, role) =>
  ({ ...base, "app.user_id": userId, "app.role": role, "app.agency_wide": "true" });
const bootstrapScope = (kc) => ({ ...base, "app.auth_keycloak_id": kc });
const actorScope = (userId, role) => ({ ...base, "app.user_id": userId, "app.role": role });
// Webhook scope binds to the ONE invoice matched after HMAC (Run15 F1):
// app.webhook_invoice_id must be set by withWebhookScope in the app.
const webhookScope = (invoiceId = ID.invA) =>
  ({ ...base, "app.webhook": "razorpay", "app.webhook_invoice_id": invoiceId });
const noScope = () => ({ ...base });

// expect: {rows:n} | {affected:n} | {error:true}
const CHECKS = [
  // --- deny by default -----------------------------------------------------
  ["C01","no GUCs: invoices invisible", noScope(), `SELECT id FROM "Invoice"`, {rows:0}],
  ["C02","no GUCs: reports invisible", noScope(), `SELECT id FROM "Report"`, {rows:0}],
  ["C03","no GUCs: tenants invisible", noScope(), `SELECT id FROM "Tenant"`, {rows:0}],
  ["C04","no GUCs: users invisible", noScope(), `SELECT id FROM "User"`, {rows:0}],
  ["C05","malformed tenant GUC: tasks invisible",
    tenantScope(U.clientA,"CLIENT","not-a-uuid"), `SELECT id FROM "Task"`, {rows:0}],
  ["C06","role GUC unset in tenant scope: invoices invisible (NULL <> ADMIN)",
    {...base,"app.tenant_id":A,"app.user_id":U.clientA}, `SELECT id FROM "Invoice"`, {rows:0}],

  // --- Client A (own tenant, OWNER) ---------------------------------------
  ["C10","Client A sees own published report only (no draft A, no B)",
    tenantScope(U.clientA,"CLIENT",A), `SELECT id FROM "Report"`, {rows:1}],
  ["C11","Client A sees own invoices only (2 seeded for A, none of B)",
    tenantScope(U.clientA,"CLIENT",A), `SELECT id FROM "Invoice"`, {rows:2}],
  ["C12","Client A sees own tenant row only",
    tenantScope(U.clientA,"CLIENT",A), `SELECT id FROM "Tenant"`, {rows:1}],
  ["C13","Client A cannot see internal tasks (role law: never)",
    tenantScope(U.clientA,"CLIENT",A), `SELECT id FROM "Task"`, {rows:0}],
  ["C14","Client A cannot see health snapshot (SA/AM only)",
    tenantScope(U.clientA,"CLIENT",A), `SELECT id FROM "HealthSnapshot"`, {rows:0}],
  ["C15","Client A cannot see connections (SA only)",
    tenantScope(U.clientA,"CLIENT",A), `SELECT id FROM "Connection"`, {rows:0}],
  ["C16","Client A cannot read audit log",
    tenantScope(U.clientA,"CLIENT",A), `SELECT id FROM "AuditLog"`, {rows:0}],
  ["C17","Client A sees only own notifications (recipient-only)",
    tenantScope(U.clientA,"CLIENT",A), `SELECT id FROM "Notification"`, {rows:1}],
  ["C18","Client A STAFF contact cannot see invoices (OWNER/BILLING only)",
    tenantScope(U.clientAStaff,"CLIENT",A), `SELECT id FROM "Invoice"`, {rows:0}],
  ["C19","Client A cannot INSERT invoice for tenant B",
    tenantScope(U.clientA,"CLIENT",A),
    `INSERT INTO "Invoice" (id,"tenantId",number,"baseAmountPaise","totalPaise","dueDate","updatedAt")
     VALUES ('10000000-0000-4000-8000-000000000099','${B}','DUMMY-X',1,1,'2026-12-31','${NOW}')`,
    {error:true}],
  ["C20","Client A cannot UPDATE own published report",
    tenantScope(U.clientA,"CLIENT",A),
    `UPDATE "Report" SET title='tampered' WHERE id='${ID.repPubA}'`, {affected:0}],
  ["C21","Client A cannot mark own invoice PAID",
    tenantScope(U.clientA,"CLIENT",A),
    `UPDATE "Invoice" SET status='PAID' WHERE id='${ID.invA}'`, {affected:0}],
  ["C22","Client A cannot DELETE own invoice",
    tenantScope(U.clientA,"CLIENT",A),
    `DELETE FROM "Invoice" WHERE id='10000000-0000-4000-8000-000000000024'`, {affected:0}],
  ["C23","Client A cannot UPDATE tenant B report draft",
    tenantScope(U.clientA,"CLIENT",A),
    `UPDATE "Report" SET title='tampered' WHERE id='${ID.repDraftB}'`, {affected:0}],

  // --- Admin (agency-wide, zero money, no reports) -------------------------
  ["C30","Admin agency-wide: zero invoices",
    agencyScope(U.admin,"ADMIN"), `SELECT id FROM "Invoice"`, {rows:0}],
  ["C31","Admin agency-wide: zero dunning events",
    agencyScope(U.admin,"ADMIN"), `SELECT id FROM "DunningEvent"`, {rows:0}],
  ["C32","Admin agency-wide: no reports at all (incl. drafts)",
    agencyScope(U.admin,"ADMIN"), `SELECT id FROM "Report"`, {rows:0}],
  ["C33","Admin agency-wide: no connections",
    agencyScope(U.admin,"ADMIN"), `SELECT id FROM "Connection"`, {rows:0}],
  ["C34","Admin agency-wide: no health snapshots (money-derived inputs)",
    agencyScope(U.admin,"ADMIN"), `SELECT id FROM "HealthSnapshot"`, {rows:0}],
  ["C35","Admin agency-wide: no audit log (SA only)",
    agencyScope(U.admin,"ADMIN"), `SELECT id FROM "AuditLog"`, {rows:0}],
  ["C36","Admin agency-wide: no other users' notifications",
    agencyScope(U.admin,"ADMIN"), `SELECT id FROM "Notification"`, {rows:0}],
  ["C37","Admin tenant scope A: zero invoices",
    tenantScope(U.admin,"ADMIN",A), `SELECT id FROM "Invoice"`, {rows:0}],
  ["C38","Admin tenant scope A: no draft report",
    tenantScope(U.admin,"ADMIN",A), `SELECT id FROM "Report"`, {rows:0}],
  ["C39","Admin cannot INSERT a user (SA only)",
    agencyScope(U.admin,"ADMIN"),
    `INSERT INTO "User" (id,"keycloakId",email,"displayName",role,"updatedAt")
     VALUES ('10000000-0000-4000-8000-000000000098','kc-x','x@dummy.invalid','X','TEAM','${NOW}')`,
    {error:true}],

  // --- AM / Team (assigned tenant A) ---------------------------------------
  ["C40","AM tenant A: sees tenant A invoices (assigned finance view)",
    tenantScope(U.am,"ACCOUNT_MANAGER",A), `SELECT id FROM "Invoice"`, {rows:2}],
  ["C41","AM tenant A scope: tenant B invoice invisible",
    tenantScope(U.am,"ACCOUNT_MANAGER",A),
    `SELECT id FROM "Invoice" WHERE "tenantId"='${B}'`, {rows:0}],
  ["C42","AM tenant A: sees draft report A (assigned)",
    tenantScope(U.am,"ACCOUNT_MANAGER",A),
    `SELECT id FROM "Report" WHERE status='DRAFT'`, {rows:1}],
  ["C43","Team tenant A: zero invoices (zero money)",
    tenantScope(U.team,"TEAM",A), `SELECT id FROM "Invoice"`, {rows:0}],
  ["C44","Team tenant A: zero dunning events",
    tenantScope(U.team,"TEAM",A), `SELECT id FROM "DunningEvent"`, {rows:0}],
  ["C45","Team tenant A: only own notifications",
    tenantScope(U.team,"TEAM",A), `SELECT id FROM "Notification"`, {rows:0}],
  ["C46","Team tenant A: no connections",
    tenantScope(U.team,"TEAM",A), `SELECT id FROM "Connection"`, {rows:0}],
  ["C47","Team with agency_wide GUC forced true: still confined (role-checked policies)",
    agencyScope(U.team,"TEAM"), `SELECT id FROM "Task"`, {rows:0}],
  ["C48","Client with agency_wide GUC forced true: still confined",
    agencyScope(U.clientA,"CLIENT"), `SELECT id FROM "Report"`, {rows:0}],

  // --- SA / Auditor ---------------------------------------------------------
  ["C50","SA agency-wide: sees all 3 invoices",
    agencyScope(U.sa,"SUPER_ADMIN"), `SELECT id FROM "Invoice"`, {rows:3}],
  ["C51","SA agency-wide: sees connection",
    agencyScope(U.sa,"SUPER_ADMIN"), `SELECT id FROM "Connection"`, {rows:1}],
  ["C52","SA agency-wide: reads audit log",
    agencyScope(U.sa,"SUPER_ADMIN"), `SELECT id FROM "AuditLog"`, {rows:1}],
  ["C53","Auditor agency-wide: cannot UPDATE invoice (read-only)",
    agencyScope(U.auditor,"AUDITOR"),
    `UPDATE "Invoice" SET status='PAID' WHERE id='${ID.invA}'`, {affected:0}],
  ["C54","Auditor agency-wide: cannot DELETE task (read-only)",
    agencyScope(U.auditor,"AUDITOR"),
    `DELETE FROM "Task" WHERE id='${ID.taskA}'`, {affected:0}],

  // --- Auth bootstrap / actor scope (Run 13 migration) ----------------------
  ["C60","Bootstrap: exactly the one user matching keycloak subject",
    bootstrapScope("kc-client-a"), `SELECT id FROM "User"`, {rows:1}],
  ["C61","Bootstrap: unknown subject sees nobody",
    bootstrapScope("kc-nobody"), `SELECT id FROM "User"`, {rows:0}],
  ["C62","Bootstrap: cannot read invoices",
    bootstrapScope("kc-sa"), `SELECT id FROM "Invoice"`, {rows:0}],
  ["C63","Actor scope AM: own assignments only",
    actorScope(U.am,"ACCOUNT_MANAGER"), `SELECT id FROM "ClientAssignment"`, {rows:1}],
  ["C64","Actor scope AM: own grants only",
    actorScope(U.am,"ACCOUNT_MANAGER"), `SELECT id FROM "PowerGrant"`, {rows:1}],
  ["C65","Actor scope Team: own revoked sessions only",
    actorScope(U.team,"TEAM"), `SELECT id FROM "RevokedSession"`, {rows:1}],
  ["C66","Actor scope AM: cannot see Team's revoked sessions",
    actorScope(U.am,"ACCOUNT_MANAGER"), `SELECT id FROM "RevokedSession"`, {rows:0}],
  ["C67","Non-SA cannot INSERT revoked session for another user",
    actorScope(U.am,"ACCOUNT_MANAGER"),
    `INSERT INTO "RevokedSession" (id,"userId","sessionId")
     VALUES ('10000000-0000-4000-8000-000000000097','${U.team}','dummy-sid-2')`,
    {error:true}],
  ["C68","SA agency-wide can INSERT revoked session",
    agencyScope(U.sa,"SUPER_ADMIN"),
    `INSERT INTO "RevokedSession" (id,"userId","sessionId")
     VALUES ('10000000-0000-4000-8000-000000000096','${U.team}','dummy-sid-3')`,
    {affected:1}],

  // --- Webhook scope ---------------------------------------------------------
  ["C70","Webhook: can settle UNPAID invoice to PAID",
    webhookScope(), `UPDATE "Invoice" SET status='PAID' WHERE id='${ID.invA}'`, {affected:1}],
  ["C71","Webhook: cannot VOID an invoice",
    webhookScope(), `UPDATE "Invoice" SET status='VOID' WHERE id='${ID.invA}'`, {error:true}],
  ["C72","Webhook: cannot DELETE invoice",
    webhookScope(), `DELETE FROM "Invoice" WHERE id='${ID.invA}'`, {affected:0}],
  ["C73","Webhook: cannot INSERT invoice",
    webhookScope(),
    `INSERT INTO "Invoice" (id,"tenantId",number,"baseAmountPaise","totalPaise","dueDate","updatedAt")
     VALUES ('10000000-0000-4000-8000-000000000095','${A}','DUMMY-W',1,1,'2026-12-31','${NOW}')`,
    {error:true}],
  ["C75","Webhook: bound to one invoice, cannot enumerate other tenants' invoices",
    webhookScope(), `SELECT id FROM "Invoice"`, {rows:1}],
  ["C96","Webhook: cannot settle another tenant's invoice (bound to invA)",
    webhookScope(), `UPDATE "Invoice" SET status='PAID' WHERE id='${ID.invB}'`, {affected:0}],
  ["C97","Break-glass: holder cannot DELETE own grant (self-SELECT only)",
    actorScope(U.admin,"ADMIN"), `DELETE FROM "BreakGlassGrant" WHERE id='${ID.bgGrant}'`, {affected:0}],
  ["C98","Auditor agency-wide: cannot INSERT task (read-only everywhere)",
    agencyScope(U.auditor,"AUDITOR"),
    `INSERT INTO "Task" (id,"tenantId","projectId",title,"briefInternal","updatedAt")
     VALUES ('10000000-0000-4000-8000-000000000087','${A}','${ID.projA}','x','x','${NOW}')`,
    {error:true}],
  ["C100","Admin agency-wide: no vault documents",
    agencyScope(U.admin,"ADMIN"), `SELECT id FROM "VaultDocument"`, {rows:0}],
  ["C101","Client A sees only the vault doc with a live per-document grant",
    tenantScope(U.clientA,"CLIENT",A), `SELECT id FROM "VaultDocument"`, {rows:1}],
  ["C102","Team with live REPORTS grant sees draft report of that tenant",
    tenantScope(U.team2,"TEAM",B),
    `SELECT id FROM "Report" WHERE status='DRAFT'`, {rows:1}],
  ["C74","Webhook: cannot read reports",
    webhookScope(), `SELECT id FROM "Report"`, {rows:0}],

  // --- Audit append-only / integrity constraints -----------------------------
  ["C80","Audit: actor can INSERT own entry",
    actorScope(U.am,"ACCOUNT_MANAGER"),
    `INSERT INTO "AuditLog" (id,"actorId","tenantId",action)
     VALUES ('10000000-0000-4000-8000-000000000094','${U.am}','${A}','dummy.x')`,
    {affected:1}],
  ["C81","Audit: cannot INSERT entry as another actor",
    actorScope(U.am,"ACCOUNT_MANAGER"),
    `INSERT INTO "AuditLog" (id,"actorId","tenantId",action)
     VALUES ('10000000-0000-4000-8000-000000000093','${U.sa}','${A}','dummy.x')`,
    {error:true}],
  ["C82","Audit: UPDATE denied (append-only grant)",
    agencyScope(U.sa,"SUPER_ADMIN"),
    `UPDATE "AuditLog" SET action='tampered' WHERE id='${ID.auditA}'`, {error:true}],
  ["C83","Audit: DELETE denied (append-only grant)",
    agencyScope(U.sa,"SUPER_ADMIN"),
    `DELETE FROM "AuditLog" WHERE id='${ID.auditA}'`, {error:true}],
  ["C84","Constraint: FINANCE grant with CREATE action rejected",
    agencyScope(U.sa,"SUPER_ADMIN"),
    `INSERT INTO "PowerGrant" (id,"userId",module,action,"tenantId","grantedById",reason)
     VALUES ('10000000-0000-4000-8000-000000000092','${U.team}','FINANCE','CREATE','${A}','${U.sa}','dummy')`,
    {error:true}],
  ["C85","Constraint: invoice math mismatch rejected",
    agencyScope(U.sa,"SUPER_ADMIN"),
    `INSERT INTO "Invoice" (id,"tenantId",number,"baseAmountPaise","totalPaise","dueDate","updatedAt")
     VALUES ('10000000-0000-4000-8000-000000000091','${A}','DUMMY-BAD',100,999,'2026-12-31','${NOW}')`,
    {error:true}],
  ["C86","Constraint: PUBLISHED report without publishedAt rejected",
    agencyScope(U.sa,"SUPER_ADMIN"),
    `INSERT INTO "Report" (id,"tenantId",title,status,"periodStart","periodEnd",source,"lastSyncAt",timezone,currency,"updatedAt")
     VALUES ('10000000-0000-4000-8000-000000000090','${A}','x','PUBLISHED','2026-11-01','2026-11-30','dummy','${NOW}','Asia/Kolkata','INR','${NOW}')`,
    {error:true}],
  ["C87","Constraint: CLIENT user without tenant rejected",
    agencyScope(U.sa,"SUPER_ADMIN"),
    `INSERT INTO "User" (id,"keycloakId",email,"displayName",role,"updatedAt")
     VALUES ('10000000-0000-4000-8000-000000000089','kc-y','y@dummy.invalid','Y','CLIENT','${NOW}')`,
    {error:true}],
  ["C88","Cross-tenant composite FK: task in A pointing at project B rejected",
    tenantScope(U.am,"ACCOUNT_MANAGER",A),
    `INSERT INTO "Task" (id,"tenantId","projectId",title,"briefInternal","updatedAt")
     VALUES ('10000000-0000-4000-8000-000000000088','${A}','${ID.projB}','x','x','${NOW}')`,
    {error:true}],
  ["C89","NotificationPreference: other user's prefs invisible",
    actorScope(U.am,"ACCOUNT_MANAGER"), `SELECT "userId" FROM "NotificationPreference"`, {rows:0}],
  ["C90","Break-glass: holder reads own grant",
    actorScope(U.admin,"ADMIN"), `SELECT id FROM "BreakGlassGrant"`, {rows:1}],
  ["C91","Break-glass: unrelated Team reads none",
    actorScope(U.team,"TEAM"), `SELECT id FROM "BreakGlassGrant"`, {rows:0}],
  ["C92","Child scope: Client B cannot see tenant A thread",
    tenantScope(U.clientB,"CLIENT",B), `SELECT id FROM "Thread"`, {rows:0}],
  ["C94","Client A cannot see vault doc without per-document grant",
    tenantScope(U.clientA,"CLIENT",A),
    `SELECT id FROM "VaultDocument" WHERE id='${ID.vaultA}'`, {rows:0}],
  ["C95","Team tenant A: no draft reports without REPORTS grant",
    tenantScope(U.team,"TEAM",A),
    `SELECT id FROM "Report" WHERE status='DRAFT'`, {rows:0}],
  ["C93","Child scope: Client B cannot see tenant A vault doc",
    tenantScope(U.clientB,"CLIENT",B), `SELECT id FROM "VaultDocument"`, {rows:0}],

  // --- Run16 canonical tables ---------------------------------------------
  ["R16-01","no GUCs: payments invisible", noScope(), `SELECT id FROM "Payment"`, {rows:0}],
  ["R16-02","no GUCs: retainers invisible", noScope(), `SELECT id FROM "Retainer"`, {rows:0}],
  ["R16-03","no GUCs: outbox invisible", noScope(), `SELECT id FROM "OutboxEvent"`, {rows:0}],
  ["R16-04","Client A OWNER: own payment only", tenantScope(U.clientA,"CLIENT",A), `SELECT id FROM "Payment"`, {rows:1}],
  ["R16-05","Client A OWNER: own retainer only", tenantScope(U.clientA,"CLIENT",A), `SELECT id FROM "Retainer"`, {rows:1}],
  ["R16-06","Client A OWNER: own credit note only", tenantScope(U.clientA,"CLIENT",A), `SELECT id FROM "CreditNote"`, {rows:1}],
  ["R16-07","Client A OWNER: sent proposal only, draft hidden", tenantScope(U.clientA,"CLIENT",A), `SELECT id FROM "Proposal"`, {rows:1}],
  ["R16-08","Client A: CLIENT ticket message only, INTERNAL hidden", tenantScope(U.clientA,"CLIENT",A), `SELECT id FROM "TicketMessage"`, {rows:1}],
  ["R16-09","Client A: published report section only", tenantScope(U.clientA,"CLIENT",A), `SELECT id FROM "ReportSection"`, {rows:1}],
  ["R16-10","Client A: own metric snapshot only", tenantScope(U.clientA,"CLIENT",A), `SELECT id FROM "MetricSnapshot"`, {rows:1}],
  ["R16-11","Client A: no cost entries (margin)", tenantScope(U.clientA,"CLIENT",A), `SELECT id FROM "CostEntry"`, {rows:0}],
  ["R16-12","Client A OWNER: own tax profile only", tenantScope(U.clientA,"CLIENT",A), `SELECT id FROM "TaxProfile"`, {rows:1}],
  ["R16-13","Client A: only own contact row (PII)", tenantScope(U.clientA,"CLIENT",A), `SELECT id FROM "ClientContact"`, {rows:1}],
  ["R16-14","Client A: no settings/outbox/webhook/f120/capacity", tenantScope(U.clientA,"CLIENT",A),
    `SELECT 1 WHERE (SELECT count(*) FROM "Setting")+(SELECT count(*) FROM "OutboxEvent")+(SELECT count(*) FROM "WebhookEvent")+(SELECT count(*) FROM "F120Item")+(SELECT count(*) FROM "CapacityProfile") > 0`, {rows:0}],
  ["R16-15","Client A STAFF: no payment", tenantScope(U.clientAStaff,"CLIENT",A), `SELECT id FROM "Payment"`, {rows:0}],
  ["R16-16","Client A STAFF: no retainer/proposal", tenantScope(U.clientAStaff,"CLIENT",A),
    `SELECT id FROM "Retainer" UNION ALL SELECT id FROM "Proposal"`, {rows:0}],
  ["R16-17","Client A cannot INSERT INTERNAL ticket message", tenantScope(U.clientA,"CLIENT",A),
    `INSERT INTO "TicketMessage" (id,"tenantId","ticketId","authorId",body,visibility) VALUES ('20000000-0000-4000-8000-000000000090','${A}','20000000-0000-4000-8000-000000000024','${U.clientA}','x','INTERNAL')`, {error:true}],
  ["R16-18","Admin agency: zero money tables", agencyScope(U.admin,"ADMIN"),
    `SELECT id FROM "Payment" UNION ALL SELECT id FROM "Retainer" UNION ALL SELECT id FROM "CostEntry" UNION ALL SELECT id FROM "Proposal" UNION ALL SELECT id FROM "CreditNote" UNION ALL SELECT id FROM "TaxProfile"`, {rows:0}],
  ["R16-19","Admin agency: no metric snapshots/report sections", agencyScope(U.admin,"ADMIN"),
    `SELECT id FROM "MetricSnapshot" UNION ALL SELECT id FROM "ReportSection"`, {rows:0}],
  ["R16-20","Admin agency: agency+capacity+f120+agency-setting visible", agencyScope(U.admin,"ADMIN"),
    `SELECT id FROM "Agency" UNION ALL SELECT id FROM "CapacityProfile" UNION ALL SELECT id FROM "F120Item" UNION ALL SELECT id FROM "Setting"`, {rows:4}],
  ["R16-21","Admin agency: no outbox/webhook payloads", agencyScope(U.admin,"ADMIN"),
    `SELECT id FROM "OutboxEvent" UNION ALL SELECT id FROM "WebhookEvent"`, {rows:0}],
  ["R16-22","AM tenant A: payment+retainer+credit+tax visible", tenantScope(U.am,"ACCOUNT_MANAGER",A),
    `SELECT id FROM "Payment" UNION ALL SELECT id FROM "Retainer" UNION ALL SELECT id FROM "CreditNote" UNION ALL SELECT id FROM "TaxProfile"`, {rows:4}],
  ["R16-23","AM tenant A: tenant cost only, overhead hidden", tenantScope(U.am,"ACCOUNT_MANAGER",A), `SELECT id FROM "CostEntry"`, {rows:1}],
  ["R16-24","AM tenant A: draft+sent proposals of A only", tenantScope(U.am,"ACCOUNT_MANAGER",A), `SELECT id FROM "Proposal"`, {rows:2}],
  ["R16-25","AM tenant A: tenant B payment invisible", tenantScope(U.am,"ACCOUNT_MANAGER",A),
    `SELECT id FROM "Payment" WHERE "tenantId"='${B}'`, {rows:0}],
  ["R16-26","AM cannot INSERT retainer (SA money write)", tenantScope(U.am,"ACCOUNT_MANAGER",A),
    `INSERT INTO "Retainer" (id,"tenantId","amountPaise","startDate","updatedAt") VALUES ('20000000-0000-4000-8000-000000000091','${A}',1,'2026-01-01','${NOW}')`, {error:true}],
  ["R16-27","AM tenant A: both ticket messages + sla + approval version", tenantScope(U.am,"ACCOUNT_MANAGER",A),
    `SELECT id FROM "TicketMessage" UNION ALL SELECT id FROM "SlaEvent" UNION ALL SELECT id FROM "ApprovalVersion"`, {rows:4}],
  ["R16-28","Team tenant A: zero money tables", tenantScope(U.team,"TEAM",A),
    `SELECT id FROM "Payment" UNION ALL SELECT id FROM "Retainer" UNION ALL SELECT id FROM "CostEntry" UNION ALL SELECT id FROM "Proposal"`, {rows:0}],
  ["R16-29","Team tenant A: internal+client ticket messages", tenantScope(U.team,"TEAM",A), `SELECT id FROM "TicketMessage"`, {rows:2}],
  ["R16-30","Team tenant A: published report section only (no grant)", tenantScope(U.team,"TEAM",A), `SELECT id FROM "ReportSection"`, {rows:1}],
  ["R16-31","Team: own setting+capacity+leave only", actorScope(U.team,"TEAM"),
    `SELECT id FROM "Setting" UNION ALL SELECT id FROM "CapacityProfile" UNION ALL SELECT id FROM "LeavePeriod"`, {rows:3}],
  ["R16-32","Team tenant A: f120 item visible, client never", tenantScope(U.team,"TEAM",A), `SELECT id FROM "F120Item"`, {rows:1}],
  ["R16-33","SA agency: all payments+costs, outbox+webhook", agencyScope(U.sa,"SUPER_ADMIN"),
    `SELECT id FROM "Payment" UNION ALL SELECT id FROM "CostEntry" UNION ALL SELECT id FROM "OutboxEvent" UNION ALL SELECT id FROM "WebhookEvent"`, {rows:6}],
  ["R16-34","SA agency: agency setting only (user setting is self-only)", agencyScope(U.sa,"SUPER_ADMIN"), `SELECT id FROM "Setting"`, {rows:1}],
  ["R16-35","Auditor agency: payments readable", agencyScope(U.auditor,"AUDITOR"), `SELECT id FROM "Payment"`, {rows:2}],
  ["R16-36","Auditor cannot UPDATE payment", agencyScope(U.auditor,"AUDITOR"),
    `UPDATE "Payment" SET status='FAILED' WHERE id='20000000-0000-4000-8000-000000000019'`, {affected:0}],
  ["R16-37","Auditor cannot INSERT cost entry", agencyScope(U.auditor,"AUDITOR"),
    `INSERT INTO "CostEntry" (id,"tenantId",category,"amountPaise","incurredAt") VALUES ('20000000-0000-4000-8000-000000000092','${A}','OTHER',1,'${NOW}')`, {error:true}],
  ["R16-38","Auditor: no outbox payloads", agencyScope(U.auditor,"AUDITOR"), `SELECT id FROM "OutboxEvent"`, {rows:0}],
  ["R16-39","Webhook bound invA: can INSERT payment for invA", webhookScope(),
    `INSERT INTO "Payment" (id,"tenantId","invoiceId",provider,"amountPaise","updatedAt") VALUES ('20000000-0000-4000-8000-000000000093','${A}','${ID.invA}','razorpay',100,'${NOW}')`, {affected:1}],
  ["R16-40","Webhook bound invA: cannot INSERT payment for invB", webhookScope(),
    `INSERT INTO "Payment" (id,"tenantId","invoiceId",provider,"amountPaise","updatedAt") VALUES ('20000000-0000-4000-8000-000000000094','${B}','${ID.invB}','razorpay',100,'${NOW}')`, {error:true}],
  ["R16-41","Webhook: can INSERT razorpay dedupe row", webhookScope(),
    `INSERT INTO "WebhookEvent" (id,provider,"externalEventId") VALUES ('20000000-0000-4000-8000-000000000095','razorpay','dummy-evt-2')`, {affected:1}],
  ["R16-42","Webhook: cannot INSERT other-provider dedupe row", webhookScope(),
    `INSERT INTO "WebhookEvent" (id,provider,"externalEventId") VALUES ('20000000-0000-4000-8000-000000000096','meta','dummy-evt-3')`, {error:true}],
  // R25-G: Run24 migration widened Payment_select to the bound invoice
  // only (balance/dedupe), so bound webhook sees exactly its 1 payment
  // (seed has invA+invB payments), never the other tenant's. Old rows:0
  // predated that policy; rows:1 + explicit invB probe is stricter proof.
  ["R16-43","Webhook bound invA: sees only bound invoice payment", webhookScope(), `SELECT id FROM "Payment"`, {rows:1}],
  ["R16-43b","Webhook bound invA: cannot see invB payment", webhookScope(), `SELECT id FROM "Payment" WHERE "invoiceId"='${ID.invB}'`, {rows:0}],
  ["R16-44","Composite FK: payment tenant A -> invoice B rejected (SA)", agencyScope(U.sa,"SUPER_ADMIN"),
    `INSERT INTO "Payment" (id,"tenantId","invoiceId",provider,"amountPaise","updatedAt") VALUES ('20000000-0000-4000-8000-000000000097','${A}','${ID.invB}','razorpay',100,'${NOW}')`, {error:true}],
  ["R16-45","Composite FK: ticket message A -> ticket B rejected (SA tenant scope)", tenantScope(U.sa,"SUPER_ADMIN",A),
    `INSERT INTO "TicketMessage" (id,"tenantId","ticketId","authorId",body) VALUES ('20000000-0000-4000-8000-000000000098','${A}','20000000-0000-4000-8000-000000000025','${U.sa}','x')`, {error:true}],
  ["R16-46","Composite FK: report section A -> report B rejected (SA)", agencyScope(U.sa,"SUPER_ADMIN"),
    `INSERT INTO "ReportSection" (id,"tenantId","reportId",kind,title,"sortOrder","updatedAt") VALUES ('20000000-0000-4000-8000-000000000099','${A}','${ID.repDraftB}','SUMMARY','x',9,'${NOW}')`, {error:true}],
  ["R16-47","Constraint: credit note math rejected", agencyScope(U.sa,"SUPER_ADMIN"),
    `INSERT INTO "CreditNote" (id,"tenantId","invoiceId",number,"basePaise","taxPaise","totalPaise",reason,"updatedAt") VALUES ('20000000-0000-4000-8000-000000000100','${A}','${ID.invA}','DUMMY-CN-BAD',100,10,999,'x','${NOW}')`, {error:true}],
  ["R16-48","Constraint: tax profile both owners rejected", agencyScope(U.sa,"SUPER_ADMIN"),
    `INSERT INTO "TaxProfile" (id,"ownerType","agencyId","tenantId","updatedAt") VALUES ('20000000-0000-4000-8000-000000000101','AGENCY','20000000-0000-4000-8000-000000000001','${A}','${NOW}')`, {error:true}],
  ["R16-49","Constraint: capacity hours out of range rejected", agencyScope(U.admin,"ADMIN"),
    `INSERT INTO "CapacityProfile" (id,"userId","capacityHoursPerWeek","updatedAt") VALUES ('20000000-0000-4000-8000-000000000102','${U.am}',999,'${NOW}')`, {error:true}],
  ["R16-50","Partial unique: duplicate live client assignment rejected", agencyScope(U.admin,"ADMIN"),
    `INSERT INTO "ClientAssignment" (id,"userId","tenantId","assignedById",reason) VALUES ('20000000-0000-4000-8000-000000000103','${U.am}','${A}','${U.sa}','dup')`, {error:true}],
  ["R16-51","Partial unique: duplicate agency setting key rejected", agencyScope(U.sa,"SUPER_ADMIN"),
    `INSERT INTO "Setting" (id,scope,"agencyId",key,value,"updatedAt") VALUES ('20000000-0000-4000-8000-000000000104','AGENCY','20000000-0000-4000-8000-000000000001','dummy.threshold','{}','${NOW}')`, {error:true}],
  ["R16-52","Partial unique: duplicate live power grant rejected", agencyScope(U.sa,"SUPER_ADMIN"),
    `INSERT INTO "PowerGrant" (id,"userId",module,action,"tenantId","grantedById",reason) VALUES ('20000000-0000-4000-8000-000000000105','${U.am}','FINANCE','FINANCE_VIEW','${A}','${U.sa}','dup')`, {error:true}],
  ["R16-53","Append-only: SA cannot DELETE approval version (no grant)", agencyScope(U.sa,"SUPER_ADMIN"),
    `DELETE FROM "ApprovalVersion" WHERE id='20000000-0000-4000-8000-000000000023'`, {error:true}],
  ["R16-54","Append-only: SA cannot UPDATE sla event (no grant)", agencyScope(U.sa,"SUPER_ADMIN"),
    `UPDATE "SlaEvent" SET type='MET' WHERE id='20000000-0000-4000-8000-000000000028'`, {error:true}],
  ["R16-55","Append-only: SA cannot DELETE metric snapshot (no grant)", agencyScope(U.sa,"SUPER_ADMIN"),
    `DELETE FROM "MetricSnapshot" WHERE id='20000000-0000-4000-8000-000000000031'`, {error:true}],

  // --- Run16 Loop2 auth handoff: actor-self scope (03-AUTH blocker 3) ----
  // Back-channel logout writes in the target user's actor scope; break-
  // glass use reads the grant + writes audit in holder actor scope.
  // RETURNING is the Prisma create/upsert/update shape and is pinned
  // explicitly (AuditLog INSERT without RETURNING passed even when the
  // RETURNING form was RLS-denied).
  ["AUTH-01","Logout: actor-self RevokedSession INSERT ... RETURNING",
    actorScope(U.team,"TEAM"),
    `INSERT INTO "RevokedSession" (id,"userId","sessionId",reason)
     VALUES ('30000000-0000-4000-8000-000000000001','${U.team}','dummy-sid-logout','Keycloak back-channel logout')
     RETURNING id`, {rows:1}],
  ["AUTH-02","Logout: cannot INSERT RevokedSession for another user",
    actorScope(U.team,"TEAM"),
    `INSERT INTO "RevokedSession" (id,"userId","sessionId")
     VALUES ('30000000-0000-4000-8000-000000000002','${U.am}','dummy-sid-x')`,
    {error:true}],
  ["AUTH-03","Logout: self INSERT with past expiresAt rejected",
    actorScope(U.team,"TEAM"),
    `INSERT INTO "RevokedSession" (id,"userId","sessionId","expiresAt")
     VALUES ('30000000-0000-4000-8000-000000000003','${U.team}','dummy-sid-y','2020-01-01')`,
    {error:true}],
  ["AUTH-04","Logout: self INSERT without role GUC rejected",
    {...base,"app.user_id":U.team},
    `INSERT INTO "RevokedSession" (id,"userId","sessionId")
     VALUES ('30000000-0000-4000-8000-000000000004','${U.team}','dummy-sid-z')`,
    {error:true}],
  ["AUTH-05","Logout: self upsert of existing session (Prisma shape) RETURNING",
    actorScope(U.team,"TEAM"),
    `INSERT INTO "RevokedSession" (id,"userId","sessionId",reason)
     VALUES ('30000000-0000-4000-8000-000000000005','${U.team}','dummy-sid-team','Keycloak back-channel logout')
     ON CONFLICT ("userId","sessionId") DO UPDATE
       SET reason=EXCLUDED.reason,"revokedAt"=now()
     RETURNING id`, {rows:1}],
  ["AUTH-06","Logout: self UPDATE reason/revokedAt only",
    actorScope(U.team,"TEAM"),
    `UPDATE "RevokedSession" SET reason='again',"revokedAt"=now()
     WHERE id='${ID.revokedTeam}'`, {affected:1}],
  ["AUTH-07","Negative: self UPDATE cannot rename sessionId (un-revoke)",
    actorScope(U.team,"TEAM"),
    `UPDATE "RevokedSession" SET "sessionId"='renamed'
     WHERE id='${ID.revokedTeam}'`, {error:true}],
  ["AUTH-08","Negative: self UPDATE cannot move expiresAt",
    actorScope(U.team,"TEAM"),
    `UPDATE "RevokedSession" SET "expiresAt"='2020-01-01'
     WHERE id='${ID.revokedTeam}'`, {error:true}],
  ["AUTH-09","Negative: self UPDATE cannot backdate revokedAt",
    actorScope(U.team,"TEAM"),
    `UPDATE "RevokedSession" SET "revokedAt"='2020-01-01'
     WHERE id='${ID.revokedTeam}'`, {error:true}],
  ["AUTH-10","Negative: actor cannot UPDATE another user's RevokedSession",
    actorScope(U.am,"ACCOUNT_MANAGER"),
    `UPDATE "RevokedSession" SET reason='tamper' WHERE id='${ID.revokedTeam}'`,
    {affected:0}],
  ["AUTH-11","Negative: actor cannot DELETE own RevokedSession (SA only)",
    actorScope(U.team,"TEAM"),
    `DELETE FROM "RevokedSession" WHERE id='${ID.revokedTeam}'`, {affected:0}],
  ["AUTH-12","Logout: Client actor-self RevokedSession INSERT (all roles)",
    actorScope(U.clientA,"CLIENT"),
    `INSERT INTO "RevokedSession" (id,"userId","sessionId",reason)
     VALUES ('30000000-0000-4000-8000-000000000006','${U.clientA}','dummy-sid-client','Keycloak back-channel logout')
     RETURNING id`, {rows:1}],
  ["AUTH-13","Watermark: actor-self sessionsRevokedBefore UPDATE RETURNING",
    actorScope(U.team,"TEAM"),
    `UPDATE "User" SET "sessionsRevokedBefore"=now(),"updatedAt"=now()
     WHERE id='${U.team}' RETURNING id`, {rows:1}],
  ["AUTH-14","Negative: self watermark UPDATE cannot escalate role",
    actorScope(U.team,"TEAM"),
    `UPDATE "User" SET "sessionsRevokedBefore"=now(),role='SUPER_ADMIN'
     WHERE id='${U.team}'`, {error:true}],
  ["AUTH-15","Negative: self UPDATE cannot change isActive (non-watermark column)",
    actorScope(U.team,"TEAM"),
    `UPDATE "User" SET "isActive"=false WHERE id='${U.team}'`, {error:true}],
  ["AUTH-16","Negative: actor cannot UPDATE another user's watermark",
    actorScope(U.team,"TEAM"),
    `UPDATE "User" SET "sessionsRevokedBefore"=now() WHERE id='${U.am}'`,
    {affected:0}],
  ["AUTH-17","Negative: watermark cannot move backwards",
    actorScope(U.team2,"TEAM"),
    `UPDATE "User" SET "sessionsRevokedBefore"='2026-12-01' WHERE id='${U.team2}'`,
    {error:true}],
  ["AUTH-18","Negative: watermark cannot be cleared to NULL",
    actorScope(U.team2,"TEAM"),
    `UPDATE "User" SET "sessionsRevokedBefore"=NULL WHERE id='${U.team2}'`,
    {error:true}],
  ["AUTH-19","Negative: watermark cannot be future-dated",
    actorScope(U.team,"TEAM"),
    `UPDATE "User" SET "sessionsRevokedBefore"=now()+interval '1 day'
     WHERE id='${U.team}'`, {error:true}],
  ["AUTH-20","Negative: watermark UPDATE without role GUC matches nothing",
    {...base,"app.user_id":U.team},
    `UPDATE "User" SET "sessionsRevokedBefore"=now() WHERE id='${U.team}'`,
    {affected:0}],
  ["AUTH-21","Negative: forged SUPER_ADMIN role GUC (agency_wide=false) still cannot escalate",
    actorScope(U.team,"SUPER_ADMIN"),
    `UPDATE "User" SET role='SUPER_ADMIN' WHERE id='${U.team}'`, {error:true}],
  ["AUTH-22","Regression: SA agency watermark UPDATE of another user",
    agencyScope(U.sa,"SUPER_ADMIN"),
    `UPDATE "User" SET "sessionsRevokedBefore"=now(),"updatedAt"=now()
     WHERE id='${U.am}'`, {affected:1}],
  ["AUTH-23","Regression: SA agency RevokedSession upsert for another user RETURNING",
    agencyScope(U.sa,"SUPER_ADMIN"),
    `INSERT INTO "RevokedSession" (id,"userId","sessionId",reason)
     VALUES ('30000000-0000-4000-8000-000000000007','${U.am}','dummy-sid-sa','admin revoke')
     ON CONFLICT ("userId","sessionId") DO UPDATE
       SET reason=EXCLUDED.reason,"revokedAt"=now()
     RETURNING id`, {rows:1}],
  ["AUTH-24","Break-glass: approver self-SELECT in actor scope",
    actorScope(U.sa,"SUPER_ADMIN"), `SELECT id FROM "BreakGlassGrant"`, {rows:1}],
  ["AUTH-25","Break-glass: holder AuditLog INSERT ... RETURNING (use audit)",
    actorScope(U.admin,"ADMIN"),
    `INSERT INTO "AuditLog" (id,"actorId","tenantId",action,"targetType","targetId","grantId")
     VALUES ('30000000-0000-4000-8000-000000000008','${U.admin}','${A}','BREAK_GLASS_USED','BreakGlassGrant','${ID.bgGrant}','${ID.bgGrant}')
     RETURNING id`, {rows:1}],
  ["AUTH-26","Logout: actor AuditLog INSERT ... RETURNING",
    actorScope(U.team,"TEAM"),
    `INSERT INTO "AuditLog" (id,"actorId",action,"targetType","targetId")
     VALUES ('30000000-0000-4000-8000-000000000009','${U.team}','BACKCHANNEL_LOGOUT','User','${U.team}')
     RETURNING id`, {rows:1}],
  ["AUTH-27","Audit: actor self-SELECT sees only own entries (seeded SA entry invisible)",
    actorScope(U.am,"ACCOUNT_MANAGER"), `SELECT id FROM "AuditLog"`, {rows:0}],
  ["AUTH-28","Negative: self INSERT cannot future-date revokedAt",
    actorScope(U.team,"TEAM"),
    `INSERT INTO "RevokedSession" (id,"userId","sessionId","revokedAt")
     VALUES ('30000000-0000-4000-8000-000000000011','${U.team}','dummy-sid-future',now()+interval '1 day')`,
    {error:true}],
  ["AUTH-29","Audit: cannot INSERT ... RETURNING as another actor",
    actorScope(U.team,"TEAM"),
    `INSERT INTO "AuditLog" (id,"actorId",action)
     VALUES ('30000000-0000-4000-8000-000000000010','${U.sa}','dummy.forge')
     RETURNING id`, {error:true}],
];

async function main() {
  const PGlite = await loadPGlite();
  const db = new PGlite();
  const results = [];
  const record = (id, desc, pass, observed) => results.push({ id, desc, pass, observed });

  const ver = (await db.query("SELECT version() AS v, current_user AS u")).rows[0];
  if (!jsonOut) console.log(`DB: ${ver.v}\nOwner/superuser (migrations+seed only): ${ver.u}`);

  // Apply migrations in directory order, exactly as written.
  const migDir = join(repoRoot, "packages", "db", "prisma", "migrations");
  const migrations = readdirSync(migDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
  for (const name of migrations) {
    const sql = readFileSync(join(migDir, name, "migration.sql"), "utf8");
    try {
      await db.exec(sql);
      record(`MIG:${name}`, "migration applies cleanly", true, "ok");
    } catch (e) {
      record(`MIG:${name}`, "migration applies cleanly", false, String(e.message || e).slice(0, 300));
    }
  }

  // Catalog facts (as owner): RLS coverage + app role shape.
  const cat = (await db.query(`
    SELECT
      (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='public' AND c.relkind='r') AS tables,
      (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='public' AND c.relkind='r' AND c.relrowsecurity AND c.relforcerowsecurity) AS rls_forced,
      (SELECT count(*)::int FROM pg_policies WHERE schemaname='public') AS policies,
      (SELECT rolsuper FROM pg_roles WHERE rolname='agency_app') AS app_super,
      (SELECT rolbypassrls FROM pg_roles WHERE rolname='agency_app') AS app_bypass,
      (SELECT rolcanlogin FROM pg_roles WHERE rolname='agency_app') AS app_login,
      EXISTS (SELECT 1 FROM pg_enum e JOIN pg_type t ON t.oid=e.enumtypid
        WHERE t.typname='NotificationCategory' AND e.enumlabel='SECURITY_ALERT') AS security_alert
  `)).rows[0];
  record("CAT01", "every public table has RLS ENABLE+FORCE",
    cat.tables === cat.rls_forced, `${cat.rls_forced}/${cat.tables} tables, ${cat.policies} policies`);
  record("CAT02", "agency_app is non-superuser NOBYPASSRLS NOLOGIN",
    cat.app_super === false && cat.app_bypass === false && cat.app_login === false,
    `super=${cat.app_super} bypassrls=${cat.app_bypass} login=${cat.app_login}`);
  record("CAT03", "SECURITY_ALERT enum value present (migration 2)",
    cat.security_alert === true, `present=${cat.security_alert}`);
  // Canonical inventory generated from Prisma schema (no @@map, so model
  // name = table name); catches drift instead of a stale hard-coded count.
  const schema = readFileSync(join(repoRoot, "packages/db/prisma/schema.prisma"), "utf8");
  const models = [...schema.matchAll(/^model\s+(\w+)\s*\{/gm)].map((m) => m[1]).sort();
  const actual = (await db.query(
    "SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename")).rows.map((r) => r.tablename);
  const missing = models.filter((m) => !actual.includes(m));
  const extra = actual.filter((t) => !models.includes(t));
  record("CAT04", `all ${models.length} canonical tables present (schema inventory)`,
    missing.length === 0 && extra.length === 0,
    `tables=${cat.tables} models=${models.length} missing=${missing.join(",") || "none"} extra=${extra.join(",") || "none"}`);

  await db.exec(SEED);
  record("SEED", "dummy fixtures seeded as owner", true, "ok");

  for (const [id, desc, gucs, sql, expect] of CHECKS) {
    let observed, pass;
    try {
      await db.exec("BEGIN");
      await db.exec("SET LOCAL ROLE agency_app");
      for (const [k, v] of Object.entries(gucs)) {
        await db.query("SELECT set_config($1,$2,true)", [k, v]);
      }
      const r = await db.query(sql);
      if ("rows" in expect) { observed = `rows=${r.rows.length}`; pass = r.rows.length === expect.rows; }
      else if ("affected" in expect) { observed = `affected=${r.affectedRows}`; pass = r.affectedRows === expect.affected; }
      else { observed = `no error (affected=${r.affectedRows})`; pass = false; }
    } catch (e) {
      observed = `error: ${String(e.message || e).split("\n")[0].slice(0, 160)}`;
      pass = expect.error === true;
    } finally {
      try { await db.exec("ROLLBACK"); } catch { /* tx already aborted/closed */ }
    }
    record(id, desc, pass, observed);
  }

  // GUC/role must not leak past the transaction (pool-reuse safety).
  await db.exec("BEGIN"); await db.exec("SET LOCAL ROLE agency_app");
  await db.query("SELECT set_config('app.tenant_id',$1,true)", [A]);
  await db.query("SELECT set_config('app.role','CLIENT',true)");
  await db.exec("COMMIT");
  const leak = (await db.query(
    "SELECT current_user AS u, current_setting('app.tenant_id',true) AS t")).rows[0];
  record("C99", "SET LOCAL role+GUCs do not survive transaction end",
    leak.u !== "agency_app" && (leak.t === "" || leak.t === null),
    `current_user=${leak.u} app.tenant_id=${JSON.stringify(leak.t)}`);

  await db.close();
  const pass = results.filter((r) => r.pass).length;
  const fail = results.length - pass;
  if (jsonOut) {
    console.log(JSON.stringify({ db: ver.v, total: results.length, pass, fail, results }, null, 2));
  } else {
    for (const r of results) console.log(`${r.pass ? "PASS" : "FAIL"} ${r.id} ${r.desc} — ${r.observed}`);
    console.log(`\nTOTAL ${results.length} · PASS ${pass} · FAIL ${fail}`);
  }
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => { console.error("HARNESS ERROR:", e); process.exit(2); });
