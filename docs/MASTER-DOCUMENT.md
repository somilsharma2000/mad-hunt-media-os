# MAD HUNT MEDIA — MASTER DOCUMENT

**Document ID:** MHM-MASTER-001  
**Version:** 4.2.0  
**Last updated:** 10 December 2026  
**Status:** Canonical working specification — owner review/acceptance pending  
**Product owner:** Mad Hunt Media Founder / Super Admin  
**Implementation executor:** Muse, under owner approval  
**Authority:** This is the single source of truth for Mad Hunt Media OS.  
**Change policy:** Update this document in place; do not create overlapping master or supporting documents.

> **Truth boundary:** This document is a product, operating, architecture and implementation specification. It is not proof of software implementation, deployment, legal compliance, live integration, security certification or production readiness.

## Document operating rules

1. This file is the only authoritative Mad Hunt Media project document. All requirements, architecture, implementation instructions, decisions, risks, QA cases, validation evidence, integrations and change history belong here.
2. Do not create separate competing master prompts, architecture documents, QA documents, decision logs or supporting registers. Add clearly numbered sections, tables and appendices here instead.
3. Update this same document for every accepted change. Preserve prior decisions and scope unless an explicit change is approved; record material changes in the in-document Change History.
4. Use stable requirement, decision, risk, test, integration and module IDs so changes can be traced without splitting information into separate files.
5. If Muse needs a task-specific prompt, generate it as a clearly marked excerpt from this document in the conversation; the canonical instructions remain here.
6. Historical files are archival evidence only. They are not current requirements and must never override this document.
7. Never state that a feature is verified without evidence. `IMPLEMENTED`, `VERIFIED` and `OWNER_ACCEPTED` are distinct states.

---

# 1. Document authority, scope and truth rules

## 0.1 Product definition

Mad Hunt Media OS is a central operating platform for:
- Running the agency and its internal operations.
- Managing multiple clients across different industries and business models.
- Configuring services, scopes, workflows, permissions and client portal features independently per client.
- Coordinating distributed employees, contractors, freelancers and specialist teams.
- Managing work executed inside the OS and work executed in external professional tools.
- Giving each client an isolated business workspace with the modules and integrations they are authorised and contracted to use.
- Governing communications, approvals, automations, reporting, finance, security and audit from one platform.

It is not automatically a public self-serve SaaS product. The first release is an internal agency operating system plus managed client portal. Productisation is a later business decision.

## 0.2 Scope boundary

This document describes Mad Hunt Media only. Client-specific businesses are onboarded as isolated tenants and configured from the common platform. No existing client's historical business requirements are part of the agency's core identity or platform specification.

## 0.3 Truth and status rules

- A documented requirement is not an implemented feature.
- A screen existing is not proof that its workflow works.
- A successful UI interaction is not proof of backend persistence or authorisation.
- Authentication proves identity; authorisation proves permission; validation checks input and business rules. They are separate controls.
- A connected-account label is not proof of a valid integration. Connection, scopes, ownership, health, token expiry and last successful sync must be verified.
- A task marked complete requires the defined evidence and QA gates.
- Never fabricate clients, employees, financial data, integration status, campaign metrics or test results.
- Every metric must define its formula, source, period, timezone, attribution, exclusions, freshness and limitations.
- Do not promise zero bugs. Use layered controls, automated tests, monitoring, rollback and incident recovery.
- Legal entity, registrations, tax status, contracts and statutory compliance must be confirmed by qualified people against official documents before production claims are made.

## 0.4 Completion language

Use these statuses consistently:
- `NOT_STARTED`
- `IN_PROGRESS`
- `BLOCKED`
- `IMPLEMENTED`
- `VERIFIED`
- `OWNER_ACCEPTED`
- `DEFERRED` (with reason, owner and revisit trigger)

`IMPLEMENTED` ≠ `VERIFIED`; `VERIFIED` ≠ `OWNER_ACCEPTED`.

---

# 1. Owner-approved product decisions

| Area | Decision | Architectural consequence |
|---|---|---|
| Agency identity | Mad Hunt Media | All agency-wide branding and administration use this identity; legal entity details remain subject to documentary verification. |
| Operating model | Hybrid | Managed agency execution plus a full client portal. |
| Client industries | Industry-agnostic | Common core + configurable vertical profiles and industry-specific workflows. |
| Workforce | Remote-first | Timezones, async work, leave, contractor lifecycle, secure remote access. |
| Client portal | Full | Client-visible work, approvals, requests, reports, files, integrations, communication and permitted business modules. |
| Primary priority | Agency operations | Secure foundation, agency management and delivery core precede advanced AI automation. |
| Services | Configurable catalogue | Each client gets only its contracted/authorised services and entitlements. |
| Implementation | Muse executes | This specification guides implementation; owner supplies approvals, accounts and credentials. |

## 1.1 Client industry model

Examples of client profiles the platform should be able to configure:
- Ecommerce / D2C.
- Real estate / property developers / brokers.
- Retail shops and local businesses.
- Jewellery and luxury retail.
- Restaurants / hospitality.
- Education and training.
- Professional services.
- B2B / manufacturing / distribution.
- Healthcare and other regulated services only after capability and compliance review.
- Software / technology businesses.
- Other / custom vertical.

Industry is a configurable profile, not a rigid application fork. The platform must support custom fields and vertical-specific forms without corrupting the shared data model.

## 1.2 Service catalogue

Core service families:
1. Social Media Management.
2. Performance Marketing / Paid Ads.
3. Website Design & Development.
4. SEO / Search Visibility.
5. Branding & Creative Production.
6. Photoshoot / Video / Reels Production.
7. CRM & Customer Experience.
8. AI Automation & Integrations.
9. Business Consulting & Growth Strategy.
10. Lead Generation.
11. Ecommerce Management.
12. Custom Software / Application Development.
13. Analytics & Reporting.
14. Other configurable service.

Each service is versioned and defines owner, description, eligible client types, scope, exclusions, inputs, deliverables, quantities, revision rounds, dependencies, roles/skills, effort estimates, SLA, approval gates, QA checklist, data sources, KPI definitions, cost model, pricing/rate card, automation eligibility and completion evidence.

## 1.3 Per-client enable/disable and entitlement rules

Service/module configuration is not a simple boolean. It has:
- `availability`: unavailable / available / enabled / suspended / expired.
- Contract reference and effective dates.
- Service scope and deliverable limits.
- Seats, roles and client users allowed.
- Usage limits, quotas and overage rules.
- Enabled features and disabled features.
- Integration permissions and asset ownership.
- Workflow template/version.
- Reporting entitlements.
- Support tier and SLA.
- Assigned agency pod and service owner.

Disabling a service prevents new execution or access according to policy; it does not silently delete historical tasks, approvals, files, invoices or reports. Existing records remain governed by retention, contract and offboarding rules.

---

# 2. Organisation and operating model

## 2.1 Functional departments + client delivery pods

Use a matrix structure:
- Functional departments own professional standards, skills, SOPs, QA and capacity.
- Client pods own client coordination, delivery plans and account outcomes.
- A specialist can serve multiple client pods if capacity and access policies permit.
- One person may hold multiple roles in an early-stage agency, but role permissions and separation-of-duties rules remain explicit.

## 2.2 Departments and accountability

| Department / capability | Primary responsibilities | Key outputs |
|---|---|---|
| Leadership & Strategy | Agency direction, reserved approvals, risk appetite | Strategy, priorities, decisions |
| Sales & Partnerships | Leads, qualification, pipeline, proposals | Opportunities, proposals, forecasts |
| Client Success / Account Management | Client relationship, expectations, renewals | Account plans, QBRs, health actions |
| Research & Intelligence | Market, audience, competitor and business research | Evidence-backed briefs and insights |
| Growth & Performance Marketing | Paid media strategy, execution and optimisation | Campaigns, pacing, experiments |
| SEO & Search | Technical, local, content and ecommerce SEO | Audits, roadmaps, search improvements |
| Social & Community | Social strategy, calendar, publishing, community if contracted | Content calendar, published assets, reports |
| Brand & Creative | Brand systems, design, creative direction | Brand assets and guidelines |
| Video & Production | Shoot planning, production, editing and versions | Footage, edits, final exports, rights records |
| Web, Software & Ecommerce | Discovery, design, engineering, QA, release, store operations | Requirements, builds, releases |
| CRM & Lead Operations | CRM, lead routing, qualification and lifecycle | Pipelines, forms, routing and automation |
| Automation & AI | Workflow automation, agent tooling and integration governance | Approved automations and agent workflows |
| Data & Analytics | Metric definitions, tracking, reporting and data quality | Dashboards and analytical reports |
| Project / Delivery Operations | Portfolio, schedules, dependencies and handoffs | Plans, status, delivery evidence |
| Quality & Service Governance | Independent checks, defects, rework and standards | QA records and improvement actions |
| Finance & Administration | Billing, collections, costs, procurement and administration | Financial records and reconciliations |
| Legal / Privacy Coordination | Contract workflows, data handling and review coordination | Approved templates, registers and evidence |
| Security / IT / Platform Engineering | Identity, access, platform, integrations, incident and release operations | Secure platform and operational controls |

Departments are logical capabilities, not mandatory headcount. Use skill profiles and capacity planning before hiring assumptions.

## 2.3 Client pod roles

- Account owner: relationship, commercial context, expectations and renewal.
- Delivery owner: scope, schedule, dependencies, work allocation and status.
- Strategy owner: goals, roadmap, hypotheses and KPI alignment.
- Service specialists: professional execution within assigned scope.
- QA reviewer: independent review where policy/risk requires.
- Client owner/admin: client-side authority and user administration.
- Client approver: approval authority for named deliverables/actions.

## 2.4 Remote workforce controls

- Employee, contractor and freelancer profiles.
- Contract status, start/end dates and access expiry.
- Timezone, working hours, availability, holidays and leave.
- Skills, proficiency, certifications where relevant and service eligibility.
- Workload, capacity, assignment and handoff notes.
- MFA, secure session/device policy, least privilege and access review.
- Contractor NDA/IP/confidentiality and data handling requirements.
- Joiner/mover/leaver checklist.
- Performance evaluation considers quality, complexity, outcomes and non-billable work; never rely solely on keystrokes or online presence.

---

# 3. Product navigation and user surfaces

## 3.1 Super Admin / Agency HQ navigation

1. Command Centre.
2. Clients & CRM.
3. Sales Pipeline.
4. Departments & Teams.
5. People & Skills.
6. Projects & Portfolio.
7. Tasks & Work Queue.
8. Client Pods.
9. Services & Packages.
10. Communication Centre.
11. Creative / Asset Library.
12. Integrations.
13. Automations & AI Agents.
14. Finance & Commercial.
15. Reports & Analytics.
16. Quality & SLA.
17. Risk & Incidents.
18. Knowledge & SOPs.
19. Platform Settings & Security.
20. Audit Centre.

Navigation visibility is permission- and entitlement-aware. Hiding a menu is not an authorisation control; every API and data access path must independently enforce permission.

## 3.2 Team workspace

- My Work.
- Team Queue.
- Client assignments (only authorised clients).
- Project board and milestones.
- Briefs and references.
- Files and asset versions.
- Comments and client-safe/internal discussions.
- Review requests and approvals.
- Time entries and workload.
- SOPs and knowledge.
- Notifications and handoffs.

## 3.3 Client portal

- Overview.
- Business Profile.
- Goals & Strategy.
- Services & Scope.
- Projects & Deliverables.
- Requests & Support Tickets.
- Approvals & Reviews.
- Social / Content Calendar (if enabled).
- Ads & Campaign Reporting (if enabled).
- SEO & Website Reports (if enabled).
- Leads / CRM (if enabled).
- Ecommerce workspace (if enabled).
- Software project workspace (if enabled).
- Shoot / Production workspace (if enabled).
- Files & Brand Assets.
- Meetings, Decisions & Communication.
- Integrations & Connected Accounts.
- Contracts, Invoices & Payments (permitted view).
- Client Users & Permissions.
- Privacy, Export & Offboarding Requests.

Client portal must not expose agency-only notes, other clients, staff performance, internal rates/margins, confidential vendor rates, internal incident details beyond approved communication, or AI private reasoning.

## 3.4 UX rules

- Desktop-first dense Agency HQ; responsive mobile/tablet client and team experiences.
- Role-aware dashboards with configurable widgets.
- Consistent global search and filters.
- Clear status language and timestamps in user timezone, with canonical storage in UTC.
- Every screen has loading, empty, error, stale, offline, permission-denied and retry states as relevant.
- Bulk actions require preview, count, scope and confirmation; destructive actions require stronger confirmation and audit.
- Avoid decorative controls. Every visible control must have a defined action, validation, permission and result state.
- Accessibility: keyboard navigation, focus state, labels, contrast and screen-reader semantics.
- No hidden monitoring of staff devices. Any future device/desktop companion must be transparent, consent-based and policy-governed.

---

# 4. Identity, authentication, authorisation and permission architecture

## 4.1 Authentication requirements

- Unique user identity; no shared staff accounts.
- Email/password or approved identity provider; support secure account recovery.
- MFA mandatory for Super Admin, finance, security and privileged roles; configurable/encouraged for all others.
- Secure password hashing using a current, vetted password-hashing algorithm and parameters; never store plaintext passwords.
- Email verification and invitation acceptance.
- Session inventory: device/session, creation, last activity, expiry and revoke.
- Short-lived access tokens and securely rotated refresh/session credentials; cookie settings appropriate to architecture.
- Rate limits and abuse protection for login, OTP, reset and invitation flows.
- Login alerts and suspicious sign-in handling.
- Reauthentication for high-risk actions.
- Logout from current session and revoke all sessions.
- Password reset tokens single-use, short-lived and non-enumerating.

## 4.2 Authorisation architecture

Use layered policy:
1. RBAC: role grants baseline capabilities.
2. Scope: agency-wide, department, team, client tenant, project, resource or self.
3. Relationship/ownership: assigned owner, reviewer, client stakeholder, asset owner.
4. Entitlement: contracted service/package and feature state.
5. Context: resource state, approval status, time-limited delegation, risk and environment.

Default deny. Every request is authorised server-side. Frontend visibility is only a convenience.

## 4.3 Role catalogue (templates; roles are configurable)

Agency roles:
- Agency Super Admin / Owner.
- Break-glass Platform Admin.
- Operations Admin.
- Department Head.
- Team Lead.
- Account Director / Account Manager.
- Project / Delivery Manager.
- Specialist / Employee.
- Contractor / Freelancer.
- QA Reviewer.
- Finance Manager / Finance Viewer.
- Legal / Compliance Reviewer.
- Security / Platform Engineer.
- Read-only Auditor.

Client roles:
- Client Owner.
- Client Admin.
- Client Approver.
- Marketing / Business Stakeholder.
- Finance Viewer.
- Analyst / Report Viewer.
- Contributor.
- Read-only User.

## 4.4 Permission matrix baseline

Legend: F = full within assigned scope; R = read; C = create; U = update; A = approve; X = restricted/no access. Final effective permission is the intersection of role, scope, entitlement and resource policy.

| Capability | Super Admin | Ops Admin | Dept Lead | Account/PM | Specialist | Finance | Client Owner | Client Approver | Client Viewer |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| View all clients | F | F | assigned | assigned | assigned | financial scope | own tenant | own tenant | own tenant limited |
| Create/suspend tenant | F | delegated | X | X | X | X | X | X | X |
| Create teams/users | F | delegated | department | X | X | X | own client users | X | X |
| Assign work | F | F | department | assigned clients | limited/self | X | requests only | requests only | X |
| Change role permissions | F | delegated | scoped request | X | X | X | own client roles | X | X |
| View internal notes | F with audit | authorised | authorised | authorised | assigned scope | X | X | X | X |
| View agency finance/margins | F | limited | X | X | X | F | X | X | X |
| View own invoices | F | authorised | X | limited | X | F | R | R if granted | X |
| Upload deliverable | F | F | F | F | F assigned | X | if enabled | if enabled | if enabled |
| Approve deliverable | F/reserved | delegated | service scope | assigned | normally X | X | A if designated | A if designated | X |
| Publish campaign/content | reserved/approved | policy | delegated | only if authorised | normally draft | X | client approval as required | client approval as required | X |
| Manage integrations | F with audit | delegated | service scope | request/monitor | limited | X | own assets | X | X |
| Export/delete data | privileged approval | request | X | request | X | finance retention scope | own tenant request | X | X |
| Read audit logs | platform | scoped | own scope | own scope | own activity | finance scope | own tenant audit subset | X | X |

## 4.5 Reserved and high-risk actions

Require explicit policy and often fresh named approval:
- New tenant activation and offboarding.
- Granting privileged roles or cross-client access.
- Changing billing, refunds, credit notes or bank/payment settings.
- Increasing advertising budgets or material targeting changes.
- Publishing public content or launching campaigns.
- Sending bulk outreach or customer communications.
- Changing client-owned integration scopes.
- Exporting, deleting or transferring client data/assets.
- Production releases, domain/DNS changes and destructive migrations.
- AI agent tool permissions and autonomy-level increases.

## 4.6 Super Admin safety

Super Admin has broad operational authority, but:
- Sensitive reads are logged with actor, reason, tenant, resource, timestamp and action.
- Break-glass access is time-limited, reason-bound and reviewed.
- Critical actions use reauthentication and optional second-person approval.
- A separate emergency account is protected, tested and not used for daily work.
- Admin sessions are revocable; MFA and alerting are mandatory.
- Super Admin access does not mean bypassing audit or data integrity controls.

---

# 5. Client CRM, onboarding and lifecycle

## 5.1 Client lifecycle states

`LEAD → QUALIFIED → DISCOVERY → PROPOSAL → CONTRACT_PENDING → ONBOARDING → ACTIVE → AT_RISK / PAUSED → RENEWAL / CHANGE → OFFBOARDING → CLOSED`

Transitions require permitted actor, prerequisites, evidence, timestamp and reason. No silent state jumps.

## 5.2 Client 360 record

- Legal/trading business name and verified identity status.
- Industry, sub-industry, business model, geography and timezone.
- Business description, products/services, target audiences and buying journey.
- Primary stakeholders, approvers and escalation contacts.
- Goals, baseline, constraints and success metrics.
- Active services, package, SOW, deliverables, exclusions and dates.
- Client pod and assigned agency staff.
- Connected assets and integration ownership.
- Projects, tasks, approvals, tickets, meetings and decisions.
- Billing profile, invoices, collections and commercial risk (role-limited).
- Client health signals, complaints, renewals and change history.

## 5.3 Onboarding checklist

- Qualification and industry eligibility.
- Conflict-of-interest and risk screening where appropriate.
- Business/stakeholder verification proportionate to service.
- Signed agreement, SOW, privacy/data terms and asset/IP schedule.
- Service entitlement configuration.
- Billing and payment terms.
- Client user/approver setup.
- Brand/product/service facts and prohibited claims.
- Existing account/asset ownership confirmation.
- Delegated integration authorisation.
- Baseline measurement and metric dictionary.
- Strategy/roadmap approval.
- Delivery pod and capacity booking.
- Client kickoff and first milestones.
- Client portal walkthrough.

Block activation if critical contract, ownership, authorisation or access prerequisites are missing.

## 5.4 Client health

Health is explainable, not a black-box score. Possible signals: delivery reliability, overdue approvals, unresolved issues, scope/budget variance, satisfaction, engagement, invoice status and renewal risk. Each signal needs source, freshness, weight, threshold and owner. Missing data is `UNKNOWN`, not silently green.

---

# 6. Service catalogue, package and client configuration

## 6.1 Service definition schema

Each service version contains:
- Service ID, name, category, version, owner and lifecycle state.
- Industry eligibility and restricted verticals.
- Scope, exclusions and assumptions.
- Deliverable templates and definition of done.
- Input requirements and dependencies.
- Staffing skills, role requirements and estimated effort.
- Workflow template and approval gates.
- SLA response/resolution/delivery definitions.
- Revision limits and change request path.
- Quality checklist and evidence requirements.
- Data sources, integration requirements and metric definitions.
- Direct cost model and price/rate-card references.
- Entitlement flags and usage meters.
- Automation and AI eligibility.

## 6.2 Package/contract hierarchy

`Service Catalogue → Package Version → Proposal → Signed MSA/SOW → Client Entitlement Snapshot → Delivery Orders/Projects → Usage/Change Requests`

The signed SOW and effective entitlement snapshot govern delivery. Editing a future package must not silently change an existing client's contract.

## 6.3 Feature flags and entitlements

Separate:
- Product feature flag (technical release control).
- Client entitlement (contractual right to use feature/service).
- User permission (who can use it).
- Integration capability (what provider actually supports).

A feature is available only when all required layers permit it. Never treat a UI toggle as sufficient authorisation.

## 6.4 Change control

Any change to deliverables, channels, quantity, revisions, budget, schedule, integrations, data use or service level creates a versioned change request with impact assessment, price/time impact and named approval before execution.

---

# 7. Project, task and delivery management

## 7.1 Work hierarchy

`Client → Service Engagement → Portfolio/Programme → Project → Phase/Milestone → Deliverable → Task/Subtask → Worklog/Evidence`

A deliverable can require multiple tasks and reviews. A task must have one accountable owner; collaborators and reviewers are separate roles.

## 7.2 Task fields

- Tenant/client and project references.
- Service line and work type.
- Title, brief, acceptance criteria and definition of done.
- Priority, risk/severity and status.
- Owner, collaborators, reviewer and approver.
- Estimate, due date, start date and dependencies.
- Client-visible status separate from internal status.
- Required assets, references and attachments.
- Comments, activity, version and decision history.
- Time entries, cost code and billable classification.
- Completion evidence and QA result.

## 7.3 Task state machine

`BACKLOG → READY → IN_PROGRESS → INTERNAL_REVIEW → CLIENT_REVIEW (if needed) → APPROVED → DONE`

Additional states: `BLOCKED`, `CHANGES_REQUESTED`, `CANCELLED`, `ON_HOLD`, `REOPENED`.

Rules:
- `DONE` requires acceptance criteria, evidence and required QA/approval.
- `BLOCKED` requires blocker reason, owner and next action.
- `CHANGES_REQUESTED` links to specific review comments/version.
- Reopening preserves prior completion and approval history.
- Due-date changes require reason and notify impacted owners.
- Internal notes and client-visible updates are distinct fields/streams.

## 7.4 Work allocation

Assignment considers skill match, availability, timezone, capacity, client access, conflict of interest, deadline, continuity and cost. Do not automatically allocate work solely to the person with the lowest task count. Managers can override with reason.

## 7.5 External execution workflow

For video/design/software work executed in external tools:
1. OS creates brief, task, acceptance criteria and asset links.
2. Specialist receives assigned access and downloads/opens approved materials.
3. Work occurs in professional software outside the OS.
4. Specialist uploads deliverable or approved repository/build link.
5. OS records version, author, timestamp, checksum/metadata where practical.
6. Reviewer comments on exact version.
7. Revision creates a new version; old version remains immutable.
8. Client approves the exact version when required.
9. Final handoff records source files, export formats, usage rights and ownership.

Do not claim that an editor is editing inside the OS when the actual editing happens in external software.

---

# 8. Creative, production and asset operations

## 8.1 Production lifecycle

`Request → Brief → Concept → Script/Storyboard → Pre-production → Shoot → Ingest → Edit → Internal QA → Client Review → Revision → Final Approval → Delivery/Archive`

## 8.2 Shoot planning

- Shoot request, objective, channel and deliverable list.
- Location, date, schedule and responsible producer.
- Talent/model release, location permissions and music/footage licensing.
- Shot list, equipment checklist and production budget.
- Product/brand facts and claim restrictions.
- Raw footage ingest, backup and checksum/manifest.
- Usage territory, term, channels and rights expiry.

## 8.3 Asset library

- Tenant-scoped folders and access policies.
- Brand kits, logos, fonts, product photos, footage, scripts and exports.
- Versioning, metadata, tags, search and retention.
- Rights/consent/licence records and expiry alerts.
- Approval status and approved-for-use flag.
- Signed links with short expiry and permission check.
- Malware scanning and file-type/size limits.
- Immutable evidence for final client-approved deliverables.

## 8.4 Creative QA

Check brief match, brand consistency, spelling, dimensions, platform specs, safe areas, links/CTA, audio, captions/subtitles, legal claims, licensing, export quality and correct version. QA checklist varies by asset type.

---

# 9. Communication and notification system

## 9.1 Communication model

Per client, provide distinct channels with separate membership and data visibility:
- General/client-facing.
- Project updates.
- Creative review.
- Campaign/marketing.
- Website/software delivery.
- Support/tickets.
- Agency-internal client pod channel.
- Restricted management channel.

Also support one-to-one and group messages, task-linked comments, meeting notes, decision records and announcements.

## 9.2 Communication rules

- Every message belongs to an explicit tenant and channel scope unless explicitly global.
- Internal and client-facing message streams are separate; no accidental cross-posting.
- Message edits/deletes follow retention and audit policy.
- Convert message to task/request/decision with source reference.
- Preserve attachment access controls.
- Search is permission-filtered and tenant-scoped.
- Read receipts are optional and policy-controlled.
- Retention and export rules are defined per contract and legal basis.

## 9.3 Notification engine

Channels: in-app, email, push and optional approved messaging integrations. Notification preferences include severity, event type, quiet hours and timezone. Critical security/approval events may override quiet hours according to policy.

Notification event fields: recipient, tenant, event, resource, urgency, channel, template version, delivery state, retry count, deduplication key and read/action state.

Never put sensitive client data or secrets into notification previews unnecessarily.

---

# 10. Finance, commercial operations and project accounting

## 10.1 Finance modules

- Proposal and pricing version.
- Contract/SOW and billing schedule.
- Invoice, invoice line, tax treatment reference and due date.
- Payment, receipt and reconciliation reference.
- Credit note, refund and adjustment.
- Agency expense and vendor bill.
- Purchase request/order and approval.
- Project cost and time allocation.
- Work in progress (WIP) and unbilled work.
- Budget, forecast and variance.
- Client/service profitability.
- Collections and overdue workflow.

## 10.2 Financial distinctions

Never conflate:
- Contracted value.
- Recognised/accounting revenue.
- Invoice amount.
- Cash collected.
- Outstanding receivable.
- Agency fee.
- Client media spend.
- Third-party subscription.
- Pass-through expense.
- Tax liability.
- Forecast and actual.

Financial accounting policy and tax calculations must be reviewed by a qualified accountant. The platform stores source records and reconciliations; it must not invent tax/legal treatment.

## 10.3 Project accounting

Track estimated vs actual effort; billable/non-billable time; direct labour/vendor/software/API costs; budget burn; WIP; unbilled work; forecast cost to complete; margin; and approved scope changes.

## 10.4 Finance permissions

Specialists see only their own permitted time/expense records. Account managers may see approved commercial summaries. Client users see their own invoices/payments and contract terms only. Agency margins and vendor rates remain restricted.

---

# 11. Integration architecture

## 11.1 Integration registry

For each provider connection store:
- Provider and environment.
- Client tenant and asset owner.
- Connected account/business asset IDs.
- Authorising actor and date.
- Granted scopes and purpose.
- Credential reference (never raw token in app database/logs).
- Token expiry/refresh status.
- Last successful sync and freshness.
- Webhook subscription and verification state.
- Rate limits, errors and retry state.
- Assigned agency users and roles.
- Revocation state and audit trail.

## 11.2 Integration families

- Meta Business / Ads / Pages / Instagram (subject to provider permissions and app review).
- Google Ads, Analytics, Search Console, Business Profile where supported.
- Website CMS, hosting, domains and repositories.
- CRM and email marketing platforms.
- Ecommerce platforms and order systems.
- Cloud file storage and creative tools.
- Communication and calendar providers.
- Payment/accounting providers.
- Project/creative tools where useful.

Provider capabilities and API access change. Each integration must be verified against current official documentation before implementation; do not assume all requested operations are available.

## 11.3 Integration rules

- Client owns client business assets wherever possible.
- Agency receives delegated access; do not centralise client ownership in agency accounts without explicit agreement.
- Least scopes, per-tenant credential separation and secret vault.
- OAuth state/PKCE and secure redirect validation where applicable.
- Webhook signature verification, replay protection and idempotency.
- Token refresh and expiry alerts.
- Revoke access on staff/client offboarding.
- Provider outage must not corrupt source-of-truth records.
- Manual fallback and reconciliation path for critical integrations.
- Integration health is a real state, not a static green badge.

---

# 12. Workflow and automation catalogue

## 12.1 Workflow engine architecture

Use event-driven, durable workflows with:
- Trigger/event schema and version.
- Tenant context derived from trusted server-side identity.
- Preconditions and permission checks.
- Idempotency key and deduplication.
- Step state, retries, timeout and compensation.
- Approval gates and human handoff.
- Execution log and correlation ID.
- Dead-letter queue and safe replay.
- Rate limits and tenant quotas.
- Kill switch and workflow version rollback.

Never let automation bypass business permissions or approvals.

## 12.2 Core automation catalogue

| ID | Trigger | Action | Guard / approval | Failure handling |
|---|---|---|---|---|
| WF-001 | Lead captured | Create CRM lead, assign source and owner | Spam/duplicate check | Queue retry; dead-letter |
| WF-002 | Lead qualified | Create discovery checklist | Required fields | Return validation errors |
| WF-003 | Proposal accepted | Start contract/onboarding workflow | Signed agreement verification | Hold activation |
| WF-004 | Client activated | Provision tenant workspace and default channels | Provisioning checklist | Compensate partial provisioning |
| WF-005 | Service enabled | Create entitlement snapshot and service workspace | Contract and scope check | Roll back activation |
| WF-006 | Project created | Apply project template and milestones | Template/version validation | Keep draft, alert PM |
| WF-007 | Task assigned | Notify owner and update workload | Capacity and access check | Reassign/queue alert |
| WF-008 | Task blocked | Notify PM and create escalation | Blocker reason required | Escalate if unresolved |
| WF-009 | Due date approaching | Reminder and manager digest | Quiet hours/preferences | Retry delivery |
| WF-010 | Task submitted | Start internal QA | Evidence and checklist | Reject incomplete submission |
| WF-011 | Internal QA passed | Request client approval | Exact version and approver authority | Keep awaiting approval |
| WF-012 | Client requests changes | Create revision task and preserve feedback | Version reference required | Escalate ambiguous feedback |
| WF-013 | Approval granted | Unlock publish/release step | Approval still current; version unchanged | Reapproval if version changes |
| WF-014 | Campaign budget change | Create approval request | Threshold and client policy | Block change until approval |
| WF-015 | Integration token near expiry | Notify integration owner | Current connection state | Escalate/reconnect path |
| WF-016 | Integration sync fails | Retry with backoff; create incident after threshold | Idempotency and rate limit | Dead-letter/manual fallback |
| WF-017 | New message mention | Notify mentioned authorised users | Channel membership check | Suppress unauthorised recipients |
| WF-018 | Ticket created | Categorise, set SLA and assign queue | Priority rules | Default triage queue |
| WF-019 | SLA at risk | Escalate to service owner/ops | Business calendar and pause rules | Incident if critical |
| WF-020 | Invoice due/overdue | Send finance reminders | Payment reconciliation first | Suppress if paid/disputed |
| WF-021 | Scope usage near limit | Alert account owner/client as configured | Correct usage meter | Manual reconciliation |
| WF-022 | Contract renewal window | Create renewal task and health review | Contract dates verified | Escalate missing data |
| WF-023 | Employee joins | Provision role-limited access | Manager/HR approval | Roll back partial access |
| WF-024 | Employee role changes | Recalculate permissions and invalidate stale sessions | Approved change | Fail closed |
| WF-025 | Employee exits | Revoke sessions, keys and assignments | Exit authority verified | Security incident if incomplete |
| WF-026 | Client offboarding | Freeze new work, export/retention workflow, revoke access | Contract/legal hold check | Block destructive deletion |
| WF-027 | Backup job completes | Verify integrity and log result | Backup policy | Alert and retry |
| WF-028 | AI draft produced | Route to human review | Agent/tool policy | Quarantine unsafe output |
| WF-029 | AI action requested | Check tenant, tool, budget and autonomy | Approval for restricted action | Deny and log |
| WF-030 | Critical incident | Notify response team and open incident workflow | Severity classification | Escalation fallback |

## 12.3 Automation safety rules

- No auto-publish, budget increase, bulk outreach, deletion, refunds, access escalation or production deployment without explicit policy and required approval.
- Retry only idempotent actions or actions with an explicit deduplication/compensation strategy.
- Backoff with jitter; cap retries; dead-letter after configured attempts.
- Recheck permissions and tenant membership when delayed jobs execute.
- Every workflow has an owner, runbook, metrics, alert thresholds and kill switch.
- A human can pause, cancel or safely resume a workflow where technically possible.

---

# 13. AI workforce and agent governance

## 13.1 Agent types

- Research and competitor intelligence.
- Account planning and strategy support.
- SEO analysis and content briefs.
- Paid media analysis and draft recommendations.
- Social/content ideation and drafts.
- Creative brief and production assistance.
- Website/CRO analysis.
- CRM/lead workflow assistance.
- Reporting and analytics explanation.
- Project operations and meeting action extraction.
- Finance/admin assistance.
- QA/security/compliance support.

## 13.2 Agent registry

Each agent has owner, purpose, tenant scope, model/provider, version, prompt/policy version, tools, data sources, autonomy level, budget, rate limits, evaluation suite, release status and rollback target.

## 13.3 Autonomy levels

- L0 Observe: read approved data and summarise.
- L1 Recommend: propose actions; no external side effects.
- L2 Draft: prepare content/configuration for review.
- L3 Execute only pre-authorised low-risk actions within strict client-specific limits.
- L4 Restricted/high-impact actions require named human approval.

## 13.4 AI security

- Tenant-scoped retrieval and memory.
- No cross-client memory or retrieval unless explicitly approved, legally permitted and appropriately anonymised.
- Treat retrieved documents, web pages and user uploads as untrusted data, not system instructions.
- Tool allowlists, parameter validation, output validation and server-side authorisation.
- Prompt injection testing, exfiltration testing and malicious-file controls.
- Cost/time/token budgets and runaway-loop prevention.
- Full trace of actor, tenant, task, source references, tools, approvals, cost, latency and outcome; do not log secrets.
- Human handoff, kill switch and rollback.

---

# 14. Data architecture and database design

## 14.1 Recommended starting architecture

- Modular monolith with clear bounded contexts; do not start with microservices without measured need.
- PostgreSQL as transactional source of truth, with enforced Row-Level Security or an equivalently tested tenant boundary.
- Backend-owned state transitions and validation; frontend never owns financial or permission truth.
- Object storage for files with tenant-aware authorization and short-lived signed URLs.
- Durable queue/workflow engine for asynchronous work.
- Transactional outbox/inbox for reliable event publication/consumption.
- Search, cache and analytics are derived systems with tenant scope and freshness controls.
- Secrets manager for OAuth tokens, API keys and signing secrets.
- Separate dev/staging/production environments and separate credentials.

Final stack selection remains an ADR after comparing developer capability, hosting, cost, security, scale and provider support.

## 14.2 Data ownership classes

- Agency-global: users, departments, generic service catalogue, platform policies and generic SOPs.
- Tenant-owned: client business data, projects, chats, files, campaign data, leads, reports and integration records.
- User-owned: personal preferences and private settings.
- Explicitly shared: approved templates or public research with documented sharing basis.
- Derived aggregate: anonymised cross-client metrics only under approved policy and re-identification review.

## 14.3 Core entity domains

### Identity and organisation
`users, user_profiles, identities, sessions, mfa_methods, invitations, agencies, legal_entities, departments, teams, team_memberships, employment_records, contractor_records, skills, user_skills, availability, leave_records, role_definitions, permissions, role_permissions, user_role_assignments, scoped_delegations`

### Tenant and client CRM
`tenants, tenant_profiles, industry_profiles, tenant_custom_fields, tenant_memberships, client_contacts, stakeholders, stakeholder_authorities, leads, opportunities, discovery_records, proposals, proposal_versions, account_plans, client_health_signals, client_decisions`

### Commercial and entitlements
`service_definitions, service_versions, packages, package_versions, package_items, contracts, contract_versions, statements_of_work, sow_line_items, amendments, entitlements, entitlement_features, usage_counters, rate_cards, change_requests, sla_policies`

### Delivery
`portfolios, projects, project_members, phases, milestones, deliverables, tasks, task_dependencies, task_assignments, task_watchers, task_comments, task_status_history, reviews, approvals, approval_versions, time_entries, worklogs, risks, blockers`

### Creative and assets
`folders, assets, asset_versions, asset_metadata, asset_rights, consent_records, file_scans, asset_links, creative_briefs, shoot_plans, shot_lists, production_sessions, deliverable_exports`

### Communication and support
`channels, channel_memberships, messages, message_attachments, message_reactions, message_reads, notification_preferences, notifications, notification_deliveries, tickets, ticket_comments, ticket_sla_events, meetings, meeting_notes, decisions, action_items`

### Finance and procurement
`billing_profiles, invoices, invoice_lines, payments, payment_allocations, credit_notes, refunds, expenses, vendors, vendor_contracts, purchase_requests, purchase_orders, vendor_bills, project_costs, budgets, forecasts, wip_entries, reconciliations`

### Integrations and automation
`integration_providers, integration_connections, connected_assets, credential_references, permission_scopes, sync_runs, webhook_endpoints, webhook_events, workflow_definitions, workflow_versions, workflow_runs, workflow_steps, idempotency_records, outbox_events, inbox_events, dead_letter_events`

### Analytics, AI and governance
`metric_definitions, metric_observations, attribution_models, reports, report_runs, experiments, data_quality_issues, agent_definitions, agent_versions, agent_tool_grants, agent_runs, agent_evaluations, ai_approvals, audit_events, security_events, incidents, postmortems, releases, migrations, backups, restore_tests, retention_policies, export_jobs, deletion_jobs`

## 14.4 Tenant scoping rules

- Every tenant-owned record has enforceable tenant ownership, either direct or through a verified parent relationship.
- Composite foreign keys or equivalent constraints prevent linking a record from tenant A to a parent in tenant B.
- Tenant context comes from server-verified identity and active membership, never solely from browser input.
- Every query path, background job, cache, search index, file operation, webhook, notification, export and report enforces tenant scope.
- Explicit platform-wide cross-tenant operations use separate privileged service identities and audit trails.
- Do not rely on opaque IDs as authorisation.

## 14.5 PostgreSQL RLS design notes

- Enable RLS on tenant-owned tables.
- Use `FORCE ROW LEVEL SECURITY` where appropriate; understand table-owner and `BYPASSRLS` bypass behavior.
- Application connection role must not be table owner, superuser or have `BYPASSRLS` for normal tenant operations.
- Define policies for SELECT/INSERT/UPDATE/DELETE as required.
- Set verified tenant context transaction-locally; clear/reset it reliably on pooled connections.
- Default deny when context or policy is missing.
- Test migrations and maintenance jobs for unintended bypass.
- RLS is defence in depth, not a replacement for API-level object authorisation.

## 14.6 Important data integrity constraints

- Foreign keys for ownership and lifecycle references.
- Unique constraints for tenant-scoped slugs/identifiers where applicable.
- Check constraints for valid numeric ranges, state enums and date relationships.
- Immutable version records for approved deliverables, SOWs and approvals.
- Monetary values stored in integer minor units or exact decimal types with currency code; never floating point.
- Time stored in UTC with explicit timezone for user/business display.
- Soft-delete only where justified; deletion/retention policy must be explicit.
- Idempotency keys for externally visible side effects.
- Optimistic concurrency/version fields for collaborative edits.
- Audit history for privileged and financially material changes.

## 14.7 Data lifecycle

Define retention and deletion for active DB, object versions, search indexes, caches, backups, exports, logs, analytics and third-party processors. Offboarding first freezes access and revokes credentials; deletion follows retention/legal-hold rules. Exports are scoped, logged, encrypted and time-limited.

---

# 15. API and backend contract standards

## 15.1 API principles

- Versioned API contracts and schema validation.
- Backend is authoritative for state transitions, permissions, entitlements and financial calculations.
- Consistent error envelope with machine-readable code, safe message, correlation ID and field errors.
- Pagination, filtering, sorting and rate limits.
- Idempotency for create/payment/publish/webhook/automation side effects.
- Optimistic concurrency for updates where race conditions matter.
- Never expose secrets or internal stack traces.

## 15.2 API domain groups

`/auth, /users, /organisations, /departments, /teams, /roles, /permissions, /tenants, /clients, /leads, /opportunities, /proposals, /contracts, /services, /entitlements, /projects, /tasks, /deliverables, /reviews, /approvals, /assets, /channels, /messages, /notifications, /tickets, /integrations, /webhooks, /workflows, /finance, /reports, /metrics, /agents, /audit, /incidents, /admin`

## 15.3 Example command patterns

- `POST /tenants` — privileged tenant creation; idempotency key; audit event.
- `POST /tenants/{id}/activate` — validate contract, entitlements, owner and onboarding gates.
- `POST /projects` — verify tenant membership, service entitlement, project template and capacity.
- `POST /tasks/{id}/assign` — verify skill, access, availability and assignment authority.
- `POST /deliverables/{id}/submit` — require evidence and version.
- `POST /approvals/{id}/decision` — verify named approver, exact version and approval expiry.
- `POST /integrations/{id}/revoke` — revoke provider credential and mark connection state.
- `POST /exports` — require scope, purpose, authority and audit.

---

# 16. Validation and business-rule catalogue

## 16.1 Input validation

- Validate all input server-side; client validation is usability only.
- Type, length, format, enum, range and required-field validation.
- Normalise and canonicalise identifiers before comparison.
- Prevent injection through parameterised queries and safe output encoding.
- Validate upload MIME/type, extension, size, malware scan and storage destination.
- Validate URLs and webhook destinations against SSRF protections and provider allowlists.
- Validate currency, amount precision, date ordering and timezone.

## 16.2 Business validation

- User cannot assign work to inactive/unavailable staff without explicit override.
- Task cannot enter review without required submission evidence.
- Deliverable cannot be approved if the version differs from the version reviewed.
- Publish/release cannot occur without required approvals and current integration authorisation.
- Client cannot access a service not included in active entitlement.
- Disabled/expired entitlement blocks new work but preserves history.
- Invoice cannot be marked paid without verified payment/reconciliation evidence.
- Budget changes above threshold require approval.
- Contract change must be approved before new scope is treated as committed.
- Offboarding cannot delete data under legal hold or active retention requirement.
- AI agent cannot invoke a tool outside its tenant, scope, budget or autonomy grant.

## 16.3 Concurrency and race conditions

- Prevent double approval, duplicate invoice/payment, repeated publish and duplicate webhook execution.
- Use optimistic concurrency or locking for contested updates.
- Approval is bound to immutable version/hash where practical.
- If scope/permission changes between scheduling and execution, re-evaluate at execution time.
- If two users change a record concurrently, surface conflict rather than silently overwrite.

---

# 17. Quality assurance and service governance

## 17.1 Definition of done

A module is not done because the UI exists. It must have:
1. Business owner and purpose.
2. Requirements and user journeys.
3. Roles, scope and permission matrix.
4. Data ownership and lifecycle.
5. Server-side validation and state transitions.
6. Normal, negative, edge, concurrency and abuse tests.
7. Tenant isolation tests.
8. Audit and observability.
9. Retry, recovery and manual fallback.
10. Accessibility and responsive checks.
11. Performance and data-quality checks.
12. Documentation, runbook and support handover.
13. Independent QA evidence.
14. Owner acceptance.

## 17.2 Cross-service QA checklists

- Social: copy, claims, brand, dimensions, links, tags, platform, schedule and approval.
- Ads: account, objective, audience, creative, landing page, tracking, budget, bid, geography, policy and client approval.
- SEO: crawl/indexability, metadata, canonical, redirects, schema, internal links, content quality and tracking.
- Website/software: requirements, accessibility, responsive, security, tests, performance, analytics, backups, rollback and release approval.
- Video/design: brief, brand, rights, captions, audio, export specs, version and approval.
- CRM/automation: consent, field mapping, deduplication, routing, suppression, failure path and audit.

---

# 18. Security, privacy and resilience

## 18.1 Threat model

Threats include cross-tenant leakage, IDOR, privilege escalation, session theft, compromised staff devices, malicious contractors, OAuth token theft, webhook spoofing/replay, prompt injection, data exfiltration, noisy-neighbour exhaustion, ransomware, accidental deletion, insider misuse and provider outage.

## 18.2 Security controls

- Zero-trust mindset: no implicit trust based on network location or device ownership.
- MFA, least privilege and short-lived sessions.
- Secure secret storage and rotation.
- Tenant isolation at API, DB, cache, search, file, queue, analytics and AI layers.
- Rate limits and abuse detection.
- Encryption in transit and at rest according to hosting/provider capabilities.
- Security headers, CSRF/XSS/SQLi/SSRF protections appropriate to architecture.
- Dependency and container scanning; patch policy.
- Audit trail protected from ordinary application mutation.
- Incident response and security contact/runbook.

## 18.3 Incident lifecycle

`DETECTED → TRIAGED → CONTAINED → ERADICATED → RECOVERED → CLIENT_COMMUNICATED (as required) → POSTMORTEM → ACTIONS_TRACKED`

Incident record: severity, affected tenants, start/detection time, scope, data classes, containment, communication, root cause, recovery, evidence and corrective actions.

## 18.4 Backup and disaster recovery

- Define RPO/RTO by service criticality; owner must approve targets.
- Encrypted backups, separate credentials and protected backup account/storage.
- Automated backup monitoring and restore tests.
- Restore test includes tenant-level isolation and current permission reapplication.
- Document regional/provider failure and manual fallback.
- Never claim backup works until restore has been tested.

## 18.5 Privacy and legal governance

- Data inventory, purpose, lawful basis/consent where applicable, minimisation, retention, processor/subprocessor register and rights request workflow.
- Contracts: MSA, SOW, NDA, DPA/data terms, IP/asset ownership, service levels, exclusions, payment, termination and handover.
- Legal templates and India-specific privacy/tax/employment obligations require qualified review for current applicability and commencement.
- Do not collect Aadhaar, financial or sensitive personal data unless there is a clear necessity, lawful basis, security design and retention rule.

---

# 19. Observability, operational metrics and dashboards

## 19.1 Telemetry

Use structured logs, metrics and distributed traces with correlation IDs. Include tenant and actor context only where safe and useful; never log passwords, tokens, secrets or unnecessary personal data.

## 19.2 Platform metrics

- API latency/error rate/availability.
- Queue depth, age, retries and dead-letter count.
- Workflow success/failure/duration.
- Integration freshness, sync success and token expiry.
- Auth failures, suspicious access and permission denials.
- Database performance and connection saturation.
- Backup success and restore-test results.
- Tenant quota consumption and noisy-neighbour signals.

## 19.3 Agency operating metrics

- Contracted recurring revenue where applicable.
- Invoiced amount, cash collected, overdue receivables.
- Direct delivery cost, contribution margin and WIP.
- Pipeline, conversion, win/loss and sales cycle.
- On-time delivery, rework, approval cycle and SLA compliance.
- Capacity, planned vs actual effort and skill gaps.
- Client health, renewal and satisfaction signals.

## 19.4 Client metrics

Only show metrics relevant to contracted service and available data. Examples: spend, reach, leads, qualified leads, conversion, CAC, ROAS, revenue attribution, organic visibility, rankings, engagement, website conversion and ecommerce performance. Define source, formula, attribution window, timezone, freshness and limitations. Do not infer profit from revenue or ROAS alone.

---

# 20. Test strategy and acceptance matrix

## 20.1 Test layers

- Unit tests: validation, permission predicates, calculations and state transitions.
- Integration tests: database, queues, storage, webhooks and provider adapters.
- API contract tests: request/response schema and errors.
- End-to-end tests: key user journeys.
- Security tests: auth, authorisation, IDOR, tenant isolation, session, upload, webhook and export.
- Concurrency tests: simultaneous updates, approvals, retries and billing.
- Resilience tests: provider timeout, queue failure, DB interruption and restore.
- Accessibility and responsive tests.
- Performance/load tests at expected workload and burst profile.
- AI evaluations: tenant leakage, prompt injection, tool misuse, factual grounding and approval compliance.

## 20.2 Mandatory tenant-isolation negative tests

Test two or more synthetic tenants and verify that tenant A cannot:
- Read, update, delete or enumerate tenant B's clients/projects/tasks/files/messages/invoices.
- Access B through guessed or modified object IDs.
- Retrieve B through search, cache, report, export or notification.
- Download B's object through manipulated or stale signed URL.
- Trigger a job/webhook that writes into B.
- Read B through AI retrieval, memory or agent tools.
- Continue access after membership/session/token revocation.
- Restore or export B's records without privileged authorisation.

Also test authorised platform cross-tenant action is explicitly scoped, justified and audited.

## 20.3 Acceptance gates

- Gate A — Architecture: ADRs and requirements signed off.
- Gate B — Security foundation: identity, tenant isolation, audit and negative tests pass.
- Gate C — Operations core: client, team, task, project, approval and communication flows pass.
- Gate D — Client portal: tenant roles, entitlements, privacy and export tests pass.
- Gate E — Finance and integrations: reconciliation, scope, token and failure tests pass.
- Gate F — Automation/AI: approval, idempotency, tenant isolation, budget and kill switch pass.
- Gate G — Production readiness: monitoring, backups, restore, runbooks, incident drill and owner acceptance.

No production client data before Gate B. No high-impact automation before Gate F.

---

# 21. Failure mode and recovery register

| Risk | Prevention | Detection | Recovery / fallback |
|---|---|---|---|
| Cross-tenant data leak | RLS, server authz, scoped storage/search/cache | Isolation tests, anomaly alerts | Revoke access, contain, investigate, notify per policy, restore/rotate |
| Overprivileged employee | Least privilege, scoped roles, access review | Permission-change audit | Revoke sessions, rollback grants, investigate |
| Wrong client asset connected | Ownership verification, tenant-bound OAuth | Asset mapping review | Disconnect, revoke token, correct mapping, audit |
| Accidental publishing | Approval-bound version, preflight gate | Publish event audit | Pause campaign/remove content where possible, incident review |
| Duplicate billing/action | Idempotency, reconciliation | Duplicate detector | Reverse/credit with approval, reconcile ledger |
| Missed deadline | Capacity planning, dependencies, escalation | SLA/aging dashboard | Replan, notify, add capacity, root-cause review |
| Lost creative files | Versioning, backup, ingest manifest | Backup and checksum checks | Restore version, recover from backup |
| Integration outage | Retry/backoff, provider health monitoring | Sync freshness and error alerts | Queue, manual fallback, reconcile later |
| AI wrong action | Tool allowlist, approval gates, budgets | Agent trace/evaluation | Kill agent, revoke tool, rollback side effect if possible |
| Staff exits without revocation | Automated leaver checklist | Access review and orphaned-account alert | Emergency revoke and incident review |
| Corrupt migration | Staging migration, backup, rollback plan | Migration validation | Roll back or restore and reconcile |
| Notification leakage | Tenant/channel recipient checks | Delivery audit and security tests | Stop sender, revoke links, investigate exposure |

---

# 22. Implementation roadmap and work allocation for Muse

## Phase 0 — Pre-build decisions and setup
- Confirm registered legal/contracting entity, owner identity and operating policies.
- Select initial hosting, framework, database, identity provider and environments through ADRs.
- Confirm first internal users and first pilot client only when owner supplies real data/authorisation.
- Define data classification, retention, privacy and incident ownership.

## Phase 1 — Secure platform foundation (P0)
1. Repository, environments, CI/CD, secrets and dependency controls.
2. Authentication, MFA, session management and invitation flow.
3. Agency organisation, users, roles, permissions and scoped membership.
4. Tenant provisioning and verified tenant context.
5. PostgreSQL schema and RLS / equivalent isolation.
6. Audit event framework.
7. Object storage and file authorisation.
8. Cross-tenant negative tests.

**Exit:** no production tenant data until identity, authorisation, tenant isolation and audit tests pass.

## Phase 2 — Agency operations core (P1)
1. Agency HQ and global navigation.
2. Client CRM / Client 360.
3. Onboarding and provisioning.
4. Departments, teams, users, skills and capacity.
5. Service catalogue, packages and entitlements.
6. Projects, milestones, tasks, dependencies and assignments.
7. Deliverables, versions, reviews and approvals.
8. Client/internal communication separation.
9. Notifications and support tickets.
10. SOP/knowledge base.

## Phase 3 — Full client portal (P2)
1. Client users and scoped roles.
2. Client dashboard and enabled modules.
3. Requests, tasks, deliverables and approvals.
4. Files, brand assets and communication.
5. Client reports and meeting/decision history.
6. Integration consent and revocation views.
7. Contract/invoice views and export/offboarding requests.

## Phase 4 — Commercial and quality maturity (P3)
1. Proposals, contracts, SOW and change control.
2. Billing, payments, collections and reconciliation.
3. Project accounting, time and direct costs.
4. Vendor/procurement management.
5. QMS, SLA and client health.

## Phase 5 — Specialist delivery workspaces (P4)
1. Social/content calendar and publishing workflow.
2. Ads campaign operations and approvals.
3. SEO audits and roadmaps.
4. Creative/shoot/video production.
5. Website/software development workspace and release controls.
6. CRM, lead generation and ecommerce operations.

## Phase 6 — Integrations and automation (P5)
1. Integration registry and secret management.
2. Provider OAuth/webhooks and health monitoring.
3. Durable workflow engine, outbox/inbox and idempotency.
4. Automation catalogue and kill switches.
5. Reconciliation and manual fallbacks.

## Phase 7 — AI workforce (P6)
1. Agent registry, tenant context and knowledge access.
2. Read/recommend/draft agents.
3. Evaluation suites and prompt-injection testing.
4. Human approval for high-impact actions.
5. Controlled low-risk execution only after evidence.

## Phase 8 — Production hardening and productisation decision (P7)
- Load and security testing.
- Backup restore and incident drill.
- Operational runbooks and support readiness.
- Accessibility and performance audit.
- Client adoption, support cost and unit economics review.
- Only then decide whether public SaaS/self-service is justified.

## 22.1 Critical path

`Identity & Tenant Security → Agency/Client Core → Service Entitlements → Projects & Approvals → Client Portal → Finance/QMS → Integrations → Automation → AI`

Parallel work can design specialist modules and data contracts, but implementation must respect this dependency order.

---

# 23. Muse implementation contract

Muse must:
1. Read this complete specification before building.
2. Produce a repository and architecture inventory before changing existing code.
3. Identify the current stack, existing modules, data model and implemented vs placeholder functionality.
4. Create an implementation plan with dependencies and migration strategy.
5. Never overwrite or delete existing data/schema without a backup and approved migration plan.
6. Implement one bounded module at a time with API, data, permissions, UI and tests together.
7. Use real persistence and real server-side validation; no fake success states or mock integrations in production UI.
8. Mark unavailable integrations clearly as `NOT_CONNECTED` or `NOT_SUPPORTED`.
9. Add tests for positive and negative paths, especially tenant isolation.
10. Report files changed, migrations, tests run, results, known gaps and manual owner actions.
11. Stop before destructive, financial, public publishing, credential or production actions that require owner approval.
12. Never claim a feature is complete without evidence.

## 23.1 Required implementation report per module

- Module and version.
- Requirements covered.
- Screens/routes/components.
- Database tables and migrations.
- API endpoints and schemas.
- Permission policies.
- State machines and business rules.
- Integrations and secrets required.
- Automations/events.
- Tests added and executed with result.
- Security checks and tenant tests.
- Known limitations and deferred items.
- Rollback/recovery procedure.
- Owner approvals needed.

---

# 24. Open owner decisions — do not invent answers

1. Exact legal/contracting entity and evidence.
2. Initial technology stack and hosting budget.
3. First internal roles/users and who holds privileged access.
4. First pilot client and initial service bundle.
5. Pricing, package limits, revision policy and support tiers.
6. Billing/tax/accounting policy confirmed by accountant.
7. Data retention and offboarding/export periods reviewed legally.
8. Client portal branding/white-label policy.
9. Advertising account and media spend ownership/payment policy.
10. Remote working hours, contractor terms and device security policy.
11. First integration priorities and provider app-review readiness.
12. RPO/RTO targets and incident escalation contacts.
13. Which client-side business operations are in scope beyond marketing and delivery.

These are explicit decision records. Where a value is unknown, the system should mark it `PENDING_OWNER_DECISION`, not fabricate a default.

---

# 25. Internal architecture audit — findings and resolutions

## 25.1 Major gaps identified and addressed in this version

- **Identity vs permissions:** separated authentication, authorisation, scope, entitlement and contextual rules.
- **Super Admin overreach:** preserved global control but added break-glass, reason logging and high-risk action gates.
- **Client service ON/OFF:** expanded to contract-backed entitlements, scope, usage, effective dates and historical retention.
- **Industry variation:** added vertical profile/configuration and capability eligibility without separate hardcoded apps.
- **Client/team chat leakage:** separated client-facing and internal channels with explicit memberships.
- **External creative tools:** defined OS as orchestration/control plane, not pretending to replace editing software.
- **Task completion ambiguity:** added immutable versions, acceptance criteria, evidence and QA.
- **Database ownership:** added data classes, entity domains, composite ownership integrity and RLS caveats.
- **Automation reliability:** added idempotency, retries, dead-letter, re-authorisation and compensation.
- **Integration ownership:** client-owned assets with delegated access, token lifecycle and revocation.
- **Finance ambiguity:** separated contracted, invoiced, collected, media spend, pass-through and costs.
- **AI safety:** added tenant-scoped retrieval, tool allowlists, autonomy levels, budget and human approvals.
- **Offboarding:** added freeze/revoke/export/retention/deletion sequencing.
- **Production readiness:** added restore tests, incident drill, acceptance gates and implementation evidence.

## 25.2 Deliberately not locked yet

- Specific frontend/backend framework, cloud vendor, queue engine and identity provider.
- Exact database schema DDL and API OpenAPI document.
- Provider-specific OAuth scopes and API endpoints until the provider and use case are selected and checked against current docs.
- Legal/tax/DPDP determinations and retention periods.
- Final pricing and staffing/headcount.
- Public SaaS launch and white-label strategy.

These are not forgotten; they require owner decisions, provider research or implementation-context inspection.

## 25.3 Audit verdict

**Specification quality:** consolidated and implementation-oriented at architecture level.  
**Internal consistency:** reviewed for separation of authentication/authorisation/entitlements, client isolation, approval state, workflow reliability and data ownership.  
**External reference basis:** OWASP multi-tenant security guidance; PostgreSQL Row-Level Security documentation; NIST SP 800-207 Zero Trust Architecture; OpenTelemetry documentation; OWASP ASVS session-management guidance.  
**Not certified:** no running code, deployment, live integration, penetration test, independent security audit, legal review or production restore test has been performed in this documentation task.

---

# 26. Reference standards and technical sources

1. OWASP Multi-Tenant Security Cheat Sheet: https://cheatsheetseries.owasp.org/cheatsheets/Multi_Tenant_Security_Cheat_Sheet.html
2. PostgreSQL Row Security Policies: https://www.postgresql.org/docs/current/ddl-rowsecurity.html
3. NIST SP 800-207 Zero Trust Architecture: https://www.nist.gov/publications/zero-trust-architecture
4. OWASP ASVS: https://owasp.org/www-project-application-security-verification-standard/
5. OpenTelemetry documentation: https://opentelemetry.io/docs/

Check the current version of each standard and provider documentation during implementation. These references guide design; citing a standard does not itself prove compliance.

---

# 27. Final handoff checklist

- [x] Agency-only scope and identity established.
- [x] Industry-agnostic client model defined.
- [x] Per-client service and feature entitlements specified.
- [x] Departments, teams and client pods specified.
- [x] Agency, team and client navigation specified.
- [x] Authentication and permission architecture specified.
- [x] Baseline role/permission matrix included.
- [x] Client lifecycle and onboarding specified.
- [x] Project/task/deliverable workflows specified.
- [x] Creative and external-tool workflows specified.
- [x] Client/internal communication separation specified.
- [x] Finance and project accounting domains specified.
- [x] Integration registry and governance specified.
- [x] Workflow and automation catalogue included.
- [x] AI workforce and autonomy controls specified.
- [x] Database entity domains and tenant isolation rules specified.
- [x] API and validation standards specified.
- [x] QA, security, resilience and test matrices specified.
- [x] Implementation roadmap and Muse contract included.
- [x] Open owner decisions explicitly recorded.
- [x] Internal architecture audit and limitations documented.
- [ ] Muse implementation completed.
- [ ] Automated tests executed against real code.
- [ ] Security/tenant-isolation tests passed in deployed environment.
- [ ] Live integrations authorised and verified.
- [ ] Backup restore and incident drills passed.
- [ ] Owner acceptance and production release approval.

**Final status: MASTER SPECIFICATION COMPLETE FOR HANDOFF; SOFTWARE IMPLEMENTATION AND PRODUCTION VALIDATION REMAIN SEPARATE EXECUTION GATES.**


# 28. Unified Muse execution and collaboration protocol

## 28.1 Role and mandate

Muse is the implementation executor. It must build the system described here, not redesign the business silently. The owner controls material product, commercial, legal, security and data decisions. ChatGPT may research, challenge assumptions, maintain this master, prepare task-specific Muse instructions and independently review evidence; it must not claim to have deployed or runtime-tested software it did not execute.

## 28.2 Mandatory work method

For each implementation task, Muse must:
1. Identify the relevant requirement IDs, affected modules, dependencies and acceptance criteria in this document.
2. Inspect the existing repository, architecture, database, routes, components, tests and deployment configuration before changing anything.
3. Explain the proposed change and identify destructive/migratory/security-sensitive effects before execution.
4. Reuse established patterns where sound; avoid needless rewrites, duplicate modules, parallel sources of truth and speculative microservices.
5. Implement backend enforcement, database constraints and auditability—not just frontend screens.
6. Add or update tests with the change; do not postpone all tests to the end.
7. Run relevant automated tests, static checks, build and migration checks; report exact commands and outcomes.
8. Review the diff for unrelated edits, secrets, debug code, dead routes, fake controls and regressions.
9. Update this master’s implementation/evidence tables only with observed results.
10. Stop and ask the owner where a decision is explicitly reserved or where a safe implementation depends on missing credentials, legal interpretation or commercial policy.

## 28.3 No-fabrication and no-shortcut rules

- No fake buttons, placeholder success, mock production data presented as real, fabricated dashboards or hard-coded integration status.
- No frontend-only security, tenant filters supplied solely by the browser, hidden admin bypasses or broad service-role access without a documented control.
- No silent data deletion, destructive migration, permission expansion, public publishing, campaign spend or financial action without required approval.
- No storing secrets in source code, client-side bundles, logs or ordinary database fields.
- No declaring tests passed unless they were run; distinguish not run, blocked, skipped and failed.
- No claiming an integration works until a real authorised account connection and a successful end-to-end test are evidenced.

## 28.4 Required implementation report

For every module or meaningful change, report:

| Field | Required content |
|---|---|
| Scope | Requirement IDs and module changed |
| Discovery | Existing implementation and dependencies found |
| Changes | Files, schema, APIs, UI, jobs and configuration changed |
| Security | Authentication, authorisation, tenant scope, validation and audit controls |
| Data | Migration, backfill, rollback and integrity impact |
| Tests | Test IDs, exact commands, pass/fail/blocked and evidence |
| Runtime | Environment, deployment and smoke-test evidence, if actually performed |
| Risks | Remaining defects, limitations and owner decisions |
| Status | NOT_STARTED / IN_PROGRESS / BLOCKED / IMPLEMENTED / VERIFIED / OWNER_ACCEPTED / DEFERRED |

# 29. Verification, validation and rechecking system

This section is mandatory and applies to every module, integration, workflow, automation, migration and release.

## 29.1 Three distinct quality questions

- **Verification — are we building it correctly?** Check conformance to documented requirements, design, code standards, security controls and testable acceptance criteria.
- **Validation — are we building the correct thing?** Check the real user/business workflow, usability, expected outcomes, operational fit and owner intent.
- **Rechecking — did anything break or become stale after the change?** Repeat relevant checks after code changes, dependency updates, data migrations, permission changes, integration changes and releases.

## 29.2 Layered gates

| Layer | What must be checked | Minimum evidence | Gate |
|---|---|---|---|
| L0 — Requirement integrity | Requirement is clear, scoped, owned, non-contradictory and linked to acceptance criteria | Requirement ID, owner, dependencies, decision references | No build on ambiguous critical requirements |
| L1 — Design review | Data ownership, tenant boundary, permissions, failure states, UX and integration feasibility | Reviewed design/API/data-flow notes | Security-sensitive design reviewed before implementation |
| L2 — Code and schema review | Types, validation, constraints, migrations, secrets, error handling, code quality | Diff review, static analysis, migration checks | No unresolved critical/high defect |
| L3 — Unit/component tests | Functions, business rules, UI states, permission helpers | Automated test output | Required tests pass |
| L4 — API/integration tests | Authentication, authorisation, persistence, idempotency, webhooks and external service behavior | API test report and provider evidence | No simulated success counted as integration pass |
| L5 — System/E2E tests | Complete user journeys across frontend, backend, database, storage and queues | Repeatable E2E test results | Critical journeys pass |
| L6 — Security and isolation | Tenant isolation, IDOR, privilege escalation, secrets, injection, abuse and AI context | Security test report, negative test evidence | Any critical cross-tenant leak blocks release |
| L7 — Operational resilience | Retry, timeout, duplicate events, queue failure, rollback, backup and restore | Fault-injection and restore evidence | Recovery path demonstrated for critical services |
| L8 — User/business validation | Representative user completes task; outcome matches intended business process | UAT record, defects, owner decision | Owner acceptance required for release scope |
| L9 — Post-change recheck | Regression, stale permissions, migration integrity, integration health and telemetry | Regression run, smoke test, monitoring check | Release only after defined recheck passes |

## 29.3 Independent recheck rule

The person or agent that implements a high-risk change should not be the only reviewer of that change. Use a separate reviewer or independent test pass for tenant isolation, identity/permission changes, finance, destructive actions, public publishing, production migrations and AI tool authority. If independent review is unavailable, mark the control `BLOCKED` or `RISK_ACCEPTED` only with explicit owner approval and a compensating control.

## 29.4 Defect severity and release blocking

- **Critical:** cross-tenant disclosure or modification, unauthorised privileged action, credential compromise, unrecoverable data loss, unauthorised financial/public action. Release blocked; incident process if live.
- **High:** core workflow unavailable, material data corruption, broken access revocation, severe integration or billing error. Release blocked unless a documented owner-approved mitigation is safe and time-limited.
- **Medium:** degraded non-critical function with a workable path. May release only with owner-visible limitation, assigned owner and due date.
- **Low:** cosmetic/minor issue with no material data, security or workflow impact. Track and schedule.

## 29.5 Recheck triggers

Run targeted and regression rechecks after: schema/API changes; role or permission changes; tenant context changes; new/changed integrations; prompt/model/tool changes; workflow or queue changes; dependency/security updates; data imports; migration/backfill; storage/CDN/search/cache changes; release/rollback; incident remediation; and any change to financial calculations or KPI definitions.

## 29.6 Evidence integrity

Each evidence record must include test ID, requirement ID, environment, build/commit identifier, date/time and timezone, tester, exact steps/command, expected result, actual result, status, logs/screenshots/report reference and known limitations. Redact secrets and personal data. Evidence from local development must not be represented as staging or production evidence.

# 30. Master registers — all maintained inside this document

Use these registers as sections/tables in this same file. Expand them in place; do not create separate register files.

## 30.1 Requirement register

| ID | Requirement | Priority | Owner | Dependencies | Acceptance criteria | Status | Evidence |
|---|---|---|---|---|---|---|---|
| REQ-BASE-001 | One canonical source of truth for Mad Hunt Media OS | P0 | Owner | Document governance | All current requirements and registers maintained in this file; historical files clearly archived | IN_PROGRESS | This document |

## 30.2 Decision and assumption register

| ID | Type | Statement | Evidence/source | Impact if wrong | Owner/action | Status |
|---|---|---|---|---|---|---|
| DEC-OPEN-001 | Decision | Exact legal entity/contracting entity | Official registration documents required | Contract, tax and ownership risk | Owner to verify | OPEN |
| ASM-001 | Assumption | Initial release is internal agency OS + managed client portal, not public self-serve SaaS | Current product direction | Scope/cost expansion | Reconfirm at productisation gate | WORKING ASSUMPTION |

## 30.3 Risk and failure register

| ID | Risk | Severity | Preventive control | Detection | Recovery | Owner | Status |
|---|---|---|---|---|---|---|---|
| RSK-001 | Cross-tenant data leakage | CRITICAL | Server-derived tenant context, RLS/equivalent, scoped storage/jobs/search | Automated negative tests and audit alerts | Disable affected access, contain, investigate, notify per policy, restore safely | Security owner | OPEN |
| RSK-002 | AI agent acts with wrong tenant or stale authority | CRITICAL | Per-run tenant binding, scoped tool gateway, approval and revocation checks | Run logs and adversarial evaluations | Kill switch, revoke tools/tokens, investigate and replay safely | AI/platform owner | OPEN |
| RSK-003 | Client asset ownership or access dispute | HIGH | Client-owned accounts, documented delegated scopes, revocation and offboarding | Integration/asset audit | Revoke agency access, transfer/export evidence | Account owner | OPEN |
| RSK-004 | Unauthorised publishing, ad spend or financial action | CRITICAL | Action limits, dual approval where required, least privilege | Approval audit and provider reconciliation | Stop action, revoke credentials, incident and remediation | Owner/finance | OPEN |
| RSK-005 | Backup/restore or deletion failure | CRITICAL | Tested backup, restore drills, retention map | Scheduled restore tests and integrity checks | Restore from verified point; communicate impact | Platform owner | OPEN |
| RSK-006 | Scope creep and unbilled work | HIGH | Contract entitlements, change requests, WIP and approval gates | Budget/effort variance reports | Pause out-of-scope work; approve change order | Account owner | OPEN |

## 30.4 Test and evidence register

| Test ID | Requirement/module | Scenario | Type | Expected result | Latest result | Build/environment | Evidence | Status |
|---|---|---|---|---|---|---|---|---|
| TST-TENANT-001 | Tenant isolation | User from Tenant A attempts to read/update/delete Tenant B objects via altered IDs | Security negative | Denied server-side; no data leak; event audited | Not run | — | — | NOT_STARTED |
| TST-TENANT-002 | Tenant isolation | Cross-tenant search, cache, file, export, notification and queued-job access | Security negative | No cross-tenant result or side effect | Not run | — | — | NOT_STARTED |
| TST-AUTH-001 | Permissions | Revoked user reuses old session/token or delayed job | Security negative | Access denied at execution time | Not run | — | — | NOT_STARTED |
| TST-APPROVAL-001 | Approvals | Material creative revision after approval | Workflow | New version requires fresh approval | Not run | — | — | NOT_STARTED |
| TST-QUEUE-001 | Workflow engine | Duplicate webhook/event delivered more than once | Reliability | Idempotent processing; one business effect | Not run | — | — | NOT_STARTED |
| TST-RESTORE-001 | Disaster recovery | Restore backup into isolated environment and reconcile integrity | Recovery | Documented RPO/RTO measured; data integrity verified | Not run | — | — | NOT_STARTED |

## 30.5 Integration capability register

| Integration ID | Provider/use case | Client asset owner | Required scopes/API capability | Auth method | App review/limits | Health evidence | Revocation path | Status |
|---|---|---|---|---|---|---|---|---|
| INT-001 | Meta Business assets and Ads | Client | To verify against current provider API and permissions | OAuth/partner access where supported | Verify app review, permissions, rate limits | Connection + successful read/write test | Client/provider revoke + token invalidation | NOT_STARTED |
| INT-002 | Google Ads / Analytics / Search Console | Client | Verify per API and account role | OAuth | Verify quotas and verification requirements | Successful scoped sync | Disconnect + token revoke | NOT_STARTED |

## 30.6 Release and change history

| Version | Date | Change | Reason | Sections affected | Verification/recheck | Owner approval |
|---|---|---|---|---|---|---|
| 4.1.0 | 09 Dec 2026 | Consolidated architecture and implementation spec into one canonical master; added unified Muse execution protocol, verification/validation/rechecking gates and in-document registers; removed legacy project references from agency scope | Eliminate overlapping documents and create one maintained source of truth | Whole document; Sections 28–30 | Structural and stale-reference audit required after upload | Pending |

# 31. Document integrity and maintenance checklist

Before every update is accepted:
- [ ] Confirm this is the current canonical Library document and current version.
- [ ] Identify all affected requirement, decision, risk, test and module IDs.
- [ ] Check that no accepted scope was silently removed.
- [ ] Check terminology, links, IDs, headings, tables and cross-references.
- [ ] Search for contradictions, duplicate requirements and stale project names.
- [ ] Check security, tenant isolation, privacy, data retention and failure paths.
- [ ] Check that implementation claims are backed by evidence and correct environment labels.
- [ ] Run a structural check (headings, tables, duplicate IDs, empty required fields).
- [ ] Run a content check (missing dependencies, edge cases, negative tests, owner decisions).
- [ ] Run an independent devil’s-advocate review for omissions and unsafe assumptions.
- [ ] Record the change in Section 30.6.
- [ ] Upload/replace this same canonical document and verify the Library version/path.

**Current document-level status:** Consolidation prepared; archive migration and Library verification pending. Software implementation, runtime tests, security certification, legal approval and owner acceptance remain unclaimed until independently evidenced.

# 97. First software artifact — local agency workflow foundation (9 December 2026)

## 97.1 Scope delivered

A runnable local prototype has been created at `/mnt/data/MadHuntMediaOS`. It is a dependency-free Python HTTP server with a browser UI and SQLite persistence. It demonstrates one small end-to-end agency workflow across four records: clients, work items, approvals and audit activity.

Implemented behaviours: overview counts; client creation/listing; work-item creation/listing with optional client relationship; approval decision (approve/request changes); append-only activity entries for implemented create/decision operations; basic input validation; parameterised SQL; foreign-key integrity; request body size cap; responsive UI.

## 97.2 Verification evidence

Command executed: `python3 -m unittest discover -s tests -v` from the project root.
Result: 4 tests passed — summary seed, client validation/create/persistence, work-item create/persistence, approval decision validation/update. This verifies the local API behaviours covered by those tests only. It does not verify browser compatibility across devices, security, multi-user operation, tenant isolation, production readiness or business workflow suitability.

## 97.3 Explicit non-claims and risks

This is not production software. It has no authentication, MFA, actor identity, role-based authorisation, tenant isolation, client portal, external integrations, background job system, billing or AI agents. “Agency Owner” is a UI label, not an authenticated role. SQLite is prototype storage. The server binds to loopback for local use; do not expose it to the internet or enter real client/personal data. Sample data is fictional demo data.

## 97.4 Architecture correction

The earlier production stack remains a hypothesis, not an irreversible commitment. This first artifact intentionally uses a minimal local runtime to validate a narrow vertical slice before adopting a more expensive multi-service stack. Production architecture must be selected after repository-free project requirements, team capability, hosting, security, cost and actual service workflow are reviewed. Before shared or client-facing use, implement identity, deterministic authorization, tenant-scoped data access, audit actor attribution, migrations, backup/restore, monitoring, CI and deployment/rollback controls.

## 97.5 Next implementation gates

1. Observe and document one actual Mad Hunt Media service workflow, including real roles, handoffs, frequency, effort and exceptions.
2. Decide whether the first pilot should be client onboarding, recurring content delivery, paid-media operations or another service based on real workload—not assumption.
3. Add proper user identity and authorization design before multi-user access.
4. Add client/tenant boundary and negative isolation tests before any client portal or shared deployment.
5. Replace prototype persistence and server structure with the reviewed production architecture; preserve validated domain behaviour and tests.

Status: `IMPLEMENTED` for the local prototype slice; `TESTED` for the four listed API tests; `INDEPENDENTLY_VERIFIED` not yet achieved; `OWNER_ACCEPTED` not yet achieved; production status: `NOT PRODUCTION READY`.

## Change History — 09 December 2026 (continued)

| Date | Sections | Change |
|---|---|---|
| 2026-12-09 | 97 | Recorded first runnable local software artifact, implemented behaviours, test evidence, explicit non-claims, architecture correction and next implementation gates. |

# 98. Domain architecture and construction map — 09 December 2026

The new companion specification `docs/DOMAIN_ARCHITECTURE_AND_CONSTRUCTION_MAP.md` is the detailed architecture baseline for building Mad Hunt Media OS from its real business domains rather than adding isolated screens. It defines 17 bounded contexts, capability hierarchy, ownership boundaries, context map, domain events, end-to-end value streams, canonical data ownership, tenant scope model, authorisation model, modular-monolith construction map, API conventions, cross-cutting controls, department-to-domain mapping, 30 failure modes, negative tests, release gates and phased vertical-slice sequence.

## 98.1 Architecture decisions

- Treat the product as an internal agency operating system with isolated client workspaces; do not assume public multi-agency SaaS productisation.
- Use a modular monolith first, with explicit domain modules and worker boundary. Avoid premature microservices.
- Keep application authorisation and database RLS as complementary controls; RLS alone is not the complete authorisation model.
- Every domain owns its business facts and tables. Cross-domain writes use application contracts/commands/events, never direct ORM/table access.
- Use transactional outbox/inbox, idempotent consumers and reconciliation for asynchronous side effects.
- Approval is bound to exact content version/hash, target and action; re-authorise immediately before execution.
- AI agents are scoped workload identities. They cannot grant themselves tools or authorise their own high-impact actions.

## 98.2 Source-of-truth and status

The supplied v0.2 archive was inspected. It is a small local Python/SQLite prototype with clients, work items, approvals, summary and activity only. The architecture companion document is a design and implementation specification, not implemented production software. The existing v0.2 prototype must remain labelled local-only and must not receive real client, workforce, financial or credential data.

## 98.3 Implementation sequence

1. Evidence-based domain discovery and architecture decision records.
2. Identity, organisation, client workspace, server-side authorisation, tenant isolation, audit.
3. Lead-to-contract-to-client activation.
4. Delivery, capacity, QA and versioned approval workflows.
5. One service vertical selected from actual workload evidence.
6. Finance, reporting, integrations, automation and AI only after their control gates.
7. Production security, restore, incident, accessibility, performance and owner-acceptance gates.

## 98.4 References

Architecture research register includes OWASP Multi-Tenant Security and Authorization guidance, PostgreSQL Row Security Policies, NIST SP 800-218 SSDF, OWASP AI Agent Security and File Upload guidance, OpenTelemetry Semantic Conventions and Temporal durable execution/retry guidance. Full links and the interpretation applied are recorded in the companion architecture document.


# 99. Phase 1 identity and organisation foundation — 09 December 2026

## 99.1 Scope implemented

The v0.4 source package adds a framework-independent TypeScript policy kernel for D01 Identity & Access and D02 Agency & Organisation, domain model types, an initial PostgreSQL migration, runtime-role provisioning guidance and focused unit tests. The authorisation kernel evaluates authenticated principal state, active/valid agency and client memberships, scoped roles, resource agency/client ownership, assigned-work ownership, financial sensitivity, MFA/recent-auth step-up and a separate time-limited dual-approved break-glass path.

The database migration draft adds agency and client workspace boundaries, OIDC issuer/subject identity references (no local passwords), memberships, departments, teams, invitations with token digests, append-only audit events, composite foreign keys, RLS policies and a narrow membership resolver for bootstrap before tenant context is established.

## 99.2 Verification evidence

Executed from `/mnt/data/MadHuntMediaOS`:

- `node tests/unit/run-unit-tests.cjs`: 10/10 policy-kernel tests passed; TypeScript compilation succeeded.
- `python3 -m unittest discover -s tests -v`: 9/9 legacy local-prototype API tests passed.
- `python3 -m py_compile server.py tests/test_api.py`: passed.
- `node --check app/app.js`: passed.

The v0.4 archive is `MadHuntMediaOS-Foundation-v0.4.zip`.

## 99.3 Critical limitations and non-claims

The policy kernel is not yet wired into HTTP routes. No OIDC provider has been selected or configured; login, MFA enrollment, recovery, sessions, CSRF, rate limiting, invitation email and access revocation are not implemented. The PostgreSQL migration has not been executed against a live PostgreSQL instance in this environment. SQL syntax, role ownership, grants, resolver execution semantics, RLS behavior, connection-pool isolation and migration rollback remain unverified. There is no production deployment or independent security review. The local Python prototype remains loopback-only and is not the production application.

## 99.4 Next implementation gates

1. Execute migration in disposable PostgreSQL CI using distinct migration-owner and non-owner runtime roles.
2. Verify runtime role has no superuser, table ownership or BYPASSRLS privileges; verify RLS is enabled for all tenant-owned tables.
3. Add integration tests for deny-by-default, cross-agency/client read/write denial, missing tenant context, pooled-connection context reset, resolver boundaries, and audit append-only enforcement.
4. Select and configure OIDC only after comparing operational ownership, MFA/recovery, session revocation, deployment and support costs.
5. Wire validated identity claims to membership resolution and the policy kernel in API middleware/guards; enforce authorization per domain command.
6. Implement invitation lifecycle, joiner/mover/leaver, access reviews and security audit workflows.
7. Build workspace UI only after the backend security gates pass.

Status: `IMPLEMENTED` for the standalone policy kernel and schema draft; `TESTED` for the listed unit tests; `DATABASE_INTEGRATION_VERIFIED` not achieved; `PRODUCTION_SECURITY_VERIFIED` not achieved; `OWNER_ACCEPTED` not achieved; production status: `NOT PRODUCTION READY`.

## Change History — 09 December 2026 (continued)

| Date | Sections | Change |
|---|---|---|
| 2026-12-09 | 99 | Added phase 1 identity/organisation implementation scope, exact test evidence, PostgreSQL/OIDC limitations and next verification gates. |

# Section 100 — Dual-Builder Governance & Safety Protocol

**Status:** Mandatory proposed operating policy; applies before any integration of the existing Muse project with GPT-created reference artifacts.

## 100.1 Non-negotiable rule
GPT and Muse may work independently, but uncontrolled merging is prohibited. No blind merge, no overwrite without backup, and no production change without verification and rollback.

## 100.2 Roles and authority
- Product Owner (user): owns business goals, priorities, material architecture decisions and final acceptance.
- Master Specification: canonical approved requirements and domain map; it is not proof of implementation.
- Muse: primary builder for the existing Muse-created application unless the Product Owner changes this assignment.
- GPT: independent architect, auditor, reviewer, test designer and implementation contributor only within an explicitly assigned scope.
- Repository/CI: technical truth for code, migrations, tests and releases.

Conflict precedence: explicit Product Owner decision -> approved Architecture Decision Record (ADR) -> Master Specification -> accepted repository implementation. Existing code proves what exists, not that its design is approved.

## 100.3 Project identity and source of truth
Before edits, record canonical repository, default branch, current commit SHA, framework/runtime versions, database, auth, storage, hosting, environments, deployments and assigned builder scopes. Muse and GPT artifacts remain separate until inspected and explicitly integrated. Similar filenames or folder names do not prove project identity.

## 100.4 Mandatory change protocol
Every change requires a ticket with problem/impact, owning domain, in/out of scope, exact modules, dependencies/contracts, risk classification, acceptance criteria, tests, migration/rollback plan, builder and reviewer. Work occurs on an isolated feature branch or working copy. No direct changes to protected main/release branches. Avoid unrelated refactors.

## 100.5 Risk classes
- Class A: isolated copy/styling changes; automated checks and review.
- Class B: workflows, APIs, jobs, reports, integrations; domain review, regression tests and owner acceptance.
- Class C: identity, permissions, tenant isolation, schema, finance, data exports/deletion, secrets, deployment, production data, AI tool permissions; explicit owner approval, independent review, migration rehearsal, verified backup/restore and targeted security tests.
- Class D: destructive production operations, disabling security, bulk messaging/publishing/spend, provider ownership changes, audit deletion or approval bypass; prohibited without explicit owner approval.

## 100.6 Merge gate
No merge unless based on latest approved commit; diff is reviewed; no unexplained deletions/config changes; lint/type/build/unit/integration/E2E and regression tests pass; migrations apply to clean and prior-version databases; tenant/authorization tests pass; no secrets or production data are in the diff; retry/idempotency/observability/rollback are covered. A green test suite is necessary but not sufficient: reviewer inspects assertions and the actual diff.

## 100.7 Data and database protection
Never connect experiments to production databases. Use separate environments and credentials. All schema changes are versioned migrations; risky migrations use expand-migrate-verify-contract. Backups must be restored in isolation to prove they work. Test tenant boundaries across APIs, exports, search, files, queues, notifications, analytics and background jobs. Use synthetic/masked data outside production. Never commit secrets.

## 100.8 Domain boundaries
Each capability has one bounded-context owner and explicit data owner. Other domains communicate through documented APIs/events, not direct table writes. Events are versioned, idempotent, traceable and have retry/dead-letter/replay policy. UI is never the security boundary. New services/databases/frameworks/major dependencies require an ADR covering problem, alternatives, operational cost, migration and rollback.

## 100.9 AI builder rules
Each builder must inspect existing code, read the relevant specification/ADR/ticket, state assumptions, preserve behaviour unless scope says otherwise, list exact changed files and commands/tests/evidence, seek approval for Class C/D, and never claim unrun tests/deployments/security reviews. No silent framework/auth/database/hosting changes; no duplicate competing domain implementation. AI output is untrusted until reviewed and tested.

## 100.10 Conflict resolution
Freeze conflicting modules; compare commit SHAs, diffs, dependencies, schema/migrations, contracts and acceptance criteria; classify the conflict; record material decisions in an ADR; retain one canonical implementation; port only reviewed changes; run regression and data-integrity checks. Never select based on UI appearance or code volume.

## 100.11 Release safety
Promote dev -> staging -> production. Require tagged commit, release notes, owner approval, health checks, monitoring and rollback instructions. Use feature flags and limited rollout where practical. Verify backups/restores, queue recovery, token revocation, incident contacts and communication plans. Monitor errors, latency, failed jobs, permission denials, tenant-boundary events, billing anomalies and provider quotas.

## 100.12 Release evidence pack
Record source SHA, ticket/builder, reviewed diff, CI/test reports, migration results, security/tenant tests, dependency/secret scans, deployment environment, backup/restore evidence for high-risk changes, known defects/accepted risks, rollback steps and owner acceptance.

## 100.13 Stop-work triggers
Stop if repository identity/base commit is uncertain; Muse/GPT differences are unexplained; secrets or real client data appear; tenant/authorization tests fail; migration recovery is unknown; builder cannot explain changes; high-risk tests are missing/flaky/happy-path-only; architecture changes lack ADR; or rollback is unavailable.

## 100.14 Muse project onboarding gate
1. Export/backup current Muse project.
2. Obtain canonical repository URL or complete source archive.
3. Record commit/version and dependency versions.
4. Map frontend, backend, DB, auth, storage, hosting, integrations and environments.
5. Run as-is and capture baseline build/tests.
6. Inspect migrations/data model without production connection.
7. Compare implementation to Master Specification/domain map.
8. Produce evidence-based gap/risk register.
9. Create protected integration branch and clean staging environment.
10. Assign one small reversible upgrade ticket only after audit.

## 100.15 Definition of done
A feature is done only when approved acceptance criteria, tests/evidence, domain/security boundaries, operational failure handling, documentation and safe release/rollback are satisfied. “Code generated”, “looks correct” or “AI says complete” are not definitions of done.

**Initial operating decision:** Until Muse is inspected, Muse's codebase is the unknown candidate system; GPT's Python/SQLite prototype and separate TypeScript foundation are reference artifacts only. Neither is merged into the other. The Product Owner designates the canonical repository after the initial audit.

### Change history
| Date | Section | Change |
|---|---|---|
| 2026-12-09 | 100 | Added mandatory dual-builder governance, change classes, merge gates, data protection, domain boundaries, AI-builder rules, conflict resolution, release evidence and Muse onboarding controls. |


# Section 101 — Research, Product Governance & Muse Execution Operating Protocol

**Status:** Mandatory operating protocol proposed for owner acceptance. This section consolidates the decisions and working rules confirmed during the 10 December 2026 product-planning discussion. It supplements Sections 1–100; where a specific owner-confirmed decision below is narrower or more recent than a general earlier statement, the specific decision governs.

## 101.1 Authority and division of responsibility

- Product Owner (Founder): owns business vision, commercial priorities, risk appetite, legal/commercial decisions, production access and final acceptance.
- ChatGPT (research and specification lead): acts as the owner's research analyst, product strategist, architecture adviser, requirements analyst, devil's-advocate reviewer, security/quality reviewer, test designer and Muse-instruction author. It must research material claims, compare alternatives, identify gaps and contradictions, recommend a best option with trade-offs, maintain decision traceability and review Muse evidence. It must not claim to have directly controlled Muse, changed a repository, executed a deployment, or verified a live system unless the relevant tool/action and evidence actually establish that fact.
- Muse (primary implementation executor): inspects the designated repository, reports actual capabilities and constraints, proposes implementation plans, writes/changes code within approved scope, runs available checks, fixes defects and returns evidence. Muse is not authorised to silently change product scope, legal/commercial policy, privileged permissions, production data, ownership or high-impact architecture.
- Repository, CI, hosting and provider consoles: technical evidence sources for code, builds, migrations, tests, integrations and deployments. A conversational claim is not a substitute for those records.
- Independent reviewer: reviews high-risk work separately from the implementer wherever feasible. If unavailable, the work remains blocked or is explicitly risk-accepted by the Product Owner with compensating controls.

The normal collaboration loop is: Owner discusses goal with ChatGPT → ChatGPT researches and updates the canonical specification/task instructions → Owner passes the relevant authoritative instruction to Muse → Muse inspects/implements and returns evidence → ChatGPT independently critiques the evidence and identifies gaps → Muse corrects → Owner accepts the result. The owner remains the approval and handoff authority unless a supported, explicitly authorised integration later changes this workflow.

## 101.2 Non-negotiable product decisions confirmed on 10 December 2026

1. Mad Hunt Media OS is one agency's internal operating system with multiple isolated client workspaces. It is not initially a public multi-agency SaaS product.
2. VAANIJYAM remains separate and must not be merged into Mad Hunt Media's agency identity or requirements. It can only appear as a client tenant if explicitly onboarded under a real client relationship.
3. Every client sees only its own tenant and only the services/features it is contractually entitled and authorised to use.
4. Client portal campaign capability is primarily visibility, performance/report/audit/recommendations, exact-version creative/deliverable approval and change requests. Campaign launch/pause, settings and budget execution remain with authorised agency personnel unless a later explicit policy grants a narrowly scoped client capability.
5. A client request to change campaign settings or budget creates a tracked agency request/approval workflow; it does not itself execute the change.
6. Client-side users may be managed within their own tenant and within agency-defined role templates. A Client Admin cannot grant agency roles, cross-tenant access, internal financial/margin access or privileged platform powers.
7. Agency Module Control and Client Entitlement Control are separate. A module can exist for the agency but remain unavailable to a client that has not purchased/been granted that service.
8. When a service is ended/disabled for a client, its section and all related historical/current service data become unavailable in that client's portal. The agency retains records according to contract, retention, legal-hold and deletion policy. Before the effective end, provide a defined client export/download window where contract and policy permit. Re-activation restores access only after a valid entitlement and permissions are re-established. Hiding client access does not mean deleting agency records.
9. Module disablement, client service cancellation, integration disconnection, data retention and permanent deletion are separate operations and must never be conflated.
10. Module removal/deprecation is a controlled migration, not a delete toggle. Dependency checks, impact preview, backup, migration, regression tests, approval and rollback are required.
11. The system should be industry-agnostic through configurable profiles and service templates, not hard-coded to one vertical. Build for future agency growth without prematurely implementing enterprise complexity.
12. The preferred starting architecture remains a modular monolith with clear domain boundaries and event-driven/durable workflow patterns where justified. Microservices are not a default requirement; split a domain only when measurable operational or scaling evidence supports it.
13. AI agents require expert skill profiles, but skills, tool access and permissions are separate controls. High skill never grants extra authority.
14. Default AI operating posture is controlled autonomy: low-risk, reversible, pre-authorised work may execute within limits; client-visible or consequential work requires review/approval as policy dictates; high-impact financial, publishing, campaign, access, destructive and production actions require explicit named approval.

## 101.3 ChatGPT research and decision protocol

For every material product, architecture, security, AI, integration, cost or launch decision:

1. Clarify the actual business outcome and constraints before choosing technology.
2. Inspect the current canonical Master Document and relevant historical evidence before asking the owner to repeat known decisions.
3. Separate confirmed facts, owner decisions, assumptions, hypotheses, estimates, recommendations and unknowns.
4. Research current primary/official sources first (standards, provider documentation, API specifications, security advisories, release notes); use credible independent sources for cross-checking and practical trade-offs.
5. Record source title/publisher, URL, access date, version/jurisdiction, what it supports, limitations and whether it is normative or advisory.
6. Compare realistic alternatives on security, fit, implementation effort, operational ownership, cost, reliability, vendor lock-in, maintainability, migration and rollback. Do not choose a tool because it is fashionable or because a vendor markets it as enterprise-ready.
7. Recommend one best-fit option, explain why, list trade-offs and state what evidence could change the recommendation.
8. Run a devil's-advocate pass: how it fails, how it is abused, how it leaks data, how it breaks under concurrency/outage, how it is misconfigured, how it is recovered, and what happens after launch.
9. Convert accepted decisions into stable requirement/decision/risk/test IDs in this same document. Do not silently overwrite a prior accepted decision; record the change and impact.
10. If research is inconclusive, mark the decision `PROVISIONAL` and define a validation experiment. Do not disguise uncertainty as certainty.
11. Ask the Product Owner only when a missing business choice materially changes ownership, money, legal obligations, user impact, irreversible data handling or risk appetite. For reversible technical choices, choose a sensible default and record it.
12. Do not claim exhaustive research. State the scope searched, sources checked, date and remaining blind spots.

## 101.4 Research quality and truth rules

- Prefer primary sources and stable standards over blog summaries. Confirm the current stable version; do not use a bleeding-edge draft as a production requirement without explicitly labelling it.
- Distinguish standards from laws, guidance from certification, vendor capability from a tested integration, and architecture proposals from implemented controls.
- For security, use threat modelling plus testable control requirements; do not rely on a generic claim such as “bank-grade security”.
- For legal, tax, employment, privacy and regulated-sector questions, identify jurisdiction and require qualified professional review where necessary. ChatGPT/Muse research is not legal certification.
- For cost estimates, state usage assumptions, pricing date, currency, taxes, quotas and uncertainty. Do not fabricate vendor pricing.
- For performance/scalability claims, require a workload model and measured tests. Do not promise unlimited scale.
- For AI capability claims, test the exact model, tools, prompts, context limits, latency, cost and failure modes in the intended workflow.
- Preserve negative findings and failed tests. Never cherry-pick only passing evidence.
- Every claim of `VERIFIED` must point to reproducible evidence from the correct environment and build/commit.

## 101.5 Mandatory expert review lenses

ChatGPT and Muse must examine the product through these disciplines. These are review responsibilities, not a claim that a separate human expert team is employed:

- Product management and business operations.
- Agency delivery operations and service design.
- Domain-driven software architecture and application engineering.
- UX, information architecture and accessibility.
- Identity, authorisation, privacy and application security.
- Database, data lifecycle, analytics and data quality.
- AI agent architecture, evaluation, safety and governance.
- Integrations, API lifecycle and automation.
- DevOps, CI/CD, observability, backup, disaster recovery and incident response.
- QA, reliability, performance and adversarial testing.
- Finance, commercial controls and service entitlement governance.
- Legal/privacy coordination and vendor/third-party risk.

A discipline must be applied when relevant; do not add ceremony or pretend to perform specialist certification that has not occurred.

## 101.6 AI Skill Registry and capability contract

Create a central Skill Registry for both human personnel and AI agents, with distinct identity, evaluation and authority models.

Each skill record should include: stable skill ID, name, definition, domain, prerequisites, version, proficiency rubric, evidence/evaluation method, expiry/revalidation policy where relevant, owner, approved knowledge sources and related tools.

Each person/agent skill assignment should include: subject, skill/version, proficiency level, evidence, assessor/evaluation run, assessed date, confidence/limitations and next review date.

Suggested proficiency rubric:
- L1 Foundation: understands terminology and performs simple guided tasks.
- L2 Practitioner: completes bounded tasks with checklists and review.
- L3 Independent: reliably handles normal tasks within defined scope.
- L4 Advanced: handles complex cases, diagnoses failures and mentors/reviews others.
- L5 Expert: designs methods, handles exceptional cases and independently quality-reviews within proven scope.

These levels are not credentials by themselves. Proficiency must be demonstrated through work samples, scenario tests, domain-specific evaluations or recognised credentials as appropriate. AI proficiency is model-, prompt-, tool- and task-version-specific and must be re-evaluated after material changes.

For every AI agent define an Agent Capability Contract: purpose; business owner; model/provider/version; system/policy version; skills and proficiency evidence; approved knowledge bases; tenant scope; tool allowlist; data classifications; read/write/side-effect scope; autonomy level; action/budget/rate limits; approval gates; output quality criteria; evaluation suite; monitoring; escalation; kill switch; rollback target; cost ceiling; and release status.

Keep three independent controls:
1. Skill: what the subject can competently do.
2. Tool capability: what the system technically permits it to invoke.
3. Authorisation: what it is allowed to do for this actor, tenant, resource, time and business state.

A skill upgrade must never automatically grant a new tool or permission. A tool grant must never bypass business authorisation. An agent cannot edit its own authority, approve its own high-impact action or silently change its evaluation criteria.

## 101.7 AI autonomy and approval policy

Use risk-based autonomy rather than one global “autonomous” switch:

- Low risk: internal research, summaries, draft creation, classification, routine report preparation and reversible internal task updates may run autonomously within a scoped budget and tenant context.
- Medium risk: client-facing drafts, recommendations, publishing preparation, campaign configuration proposals and changes to shared workflow state require designated review or a narrow pre-authorised policy.
- High risk: external publishing, campaign launch/pause, advertising budget changes, bulk outreach, payments/refunds, contract commitments, privileged access changes, data exports, deletion, integration ownership changes, production migrations and deployment require explicit named human approval with exact target, parameters, scope, limits, expiry and revocation path.

Approval must bind to the exact action, target resource, tenant, content/configuration version or hash, parameters, spend/volume cap, approver authority and expiry. Re-check permission and approval immediately before execution. Any material change invalidates the approval. Approval is not execution; execution is not success; success requires post-action verification.

## 101.8 Client service termination and data visibility policy

When a client service entitlement ends:
- Immediately prevent new service work and block client portal access to the service according to the effective termination policy.
- Hide all service-specific portal sections, reports, files, messages, tasks, dashboards, analytics and historical work from client users. Do not leave a read-only history view by default; this is the Product Owner's explicit decision.
- Before termination, provide an export/download window and clearly identify what is included, format, deadline, access method and any exclusions, subject to contract, privacy and legal requirements.
- Keep the agency's records under a documented retention schedule and legal-hold policy. Retention is not permission for unrestricted internal access; access remains role- and purpose-limited and audited.
- Revoke client-facing signed URLs, API grants, scheduled reports and service-specific access tokens where applicable. Re-evaluate queued jobs at execution time; cancel or safely transition work that is no longer authorised.
- Do not automatically disconnect a shared integration if other active services still depend on it. Evaluate dependencies and revoke only the relevant scopes/connection when safe and authorised.
- Re-activation requires a valid contract/entitlement, fresh permission evaluation, dependency checks and any required reconnection/reapproval.
- Permanent deletion is a separate controlled process after retention/legal-hold obligations are satisfied.

## 101.9 Module lifecycle and safe configuration changes

Every module must declare: module ID/version/owner; purpose; routes/UI; API contracts; data entities and ownership; permissions; events; jobs; integrations; dependencies and dependants; migrations; feature flags; health checks; tests; runbooks; cost/usage; rollback and deprecation path.

Separate states: platform unavailable; platform enabled; platform disabled/hidden; client entitlement active/suspended/expired/ended; archived/read-only internal state; deprecated; removed after migration. Never overload one boolean to represent these states.

Before changing a module, generate a configuration impact preview listing affected users, tenants, services, permissions, screens, APIs, records, reports, workflows, queues, integrations, dependencies, billing/usage and external side effects. Require explicit confirmation for high-impact changes. Apply changes through versioned configuration/migrations, run targeted and regression tests, verify health and retain a rollback route. A UI hide is not security; a feature flag is not an entitlement; a service cancellation is not data deletion.

## 101.10 Muse command and reporting protocol

The canonical Master Document is the authoritative product and build instruction. ChatGPT may produce a task-specific excerpt in the conversation, but it must reference the relevant section and IDs and must not create a competing specification.

For each phase or material task, Muse must:
1. Read the relevant Master Document sections and report the exact requirement/decision IDs being addressed.
2. Inspect the actual repository, current commit, branch, runtime, dependencies, environment, database/auth/storage/hosting, existing screens/APIs/workflows and current tests before proposing a rebuild.
3. Establish a baseline: run existing tests/build/static checks where safe; report failures before changes.
4. Map existing capability to requirements: implemented, partial, absent, broken, unsafe, duplicated or unknown. Cite exact file paths, symbols, migrations, API routes and test evidence.
5. Identify contradictions, missing dependencies, architecture risks, security gaps, UX gaps, launch risks and post-launch failure modes.
6. Propose alternatives and a phased plan with in-scope/out-of-scope items, dependencies, effort/risk, acceptance criteria, tests and rollback.
7. Stop for owner approval before Class C/D changes, new paid services, provider account/asset changes, production deployment, destructive operations or material scope/architecture changes.
8. Implement one reviewable vertical slice at a time. Preserve working behaviour; avoid unrelated refactors and placeholder-only screens.
9. Run relevant unit, integration, end-to-end, authorization, tenant-isolation, migration, accessibility, performance and failure/recovery tests according to risk.
10. Return an evidence report: commit SHA; changed files; migrations; exact commands; test counts and results; environment; logs/screenshots; known failures; residual risks; rollback; and next recommended action.
11. Never mark a requirement `VERIFIED` or phase `COMPLETE` based only on generated code, a screenshot, a passing happy-path test or its own assertion.
12. Wait for review/correction instructions before starting the next major phase.

The first Muse task is an audit-only discovery pass against the canonical Master Document and the designated repository. It must not begin broad implementation or overwrite existing work before the repository identity, current state, baseline and risks are reported and accepted.

## 101.11 ChatGPT review of Muse reports

For each Muse report, ChatGPT must:
- Check requirement coverage against the Master Document, not merely trust the report's summary.
- Inspect changed files/diffs and test assertions when available; verify that tests actually exercise the stated control and failure case.
- Distinguish static analysis, unit tests, integration tests, browser/E2E tests, staging smoke tests, production telemetry and independent security review.
- Look for false confidence: skipped tests, mocks standing in for real services, test-only bypasses, admin-role shortcuts, untested migrations, weak assertions, stale build artifacts and claims based on local-only results.
- Re-run or independently design checks where tools and artifacts permit. If unable to inspect or execute, explicitly mark the item unverified and state what evidence is missing.
- Check regressions and unintended deletions, dependency changes, secrets, data exposure, authorization bypasses, tenant-context propagation, background-job permissions, approval freshness, idempotency, retry storms, rollback and observability.
- Return a blunt review: accepted, accepted with conditions, changes required, blocked or owner decision required. Include exact defects, severity, evidence, reproduction steps, required fix and retest criteria.
- Do not praise work merely because it is large or visually polished. Product correctness, security and operational reliability take priority over code volume and UI appearance.

## 101.12 Product lifecycle and launch audit coverage

The project must be audited across the full lifecycle, not just during coding:

- Discovery: problem validity, user roles, workflows, scope, service economics, industry variation and measurable outcomes.
- Design: information architecture, usability, accessibility, data model, permissions, tenant boundaries and failure states.
- Build: code quality, dependency hygiene, migrations, secrets, API contracts, domain boundaries and tests.
- Pre-launch: threat model, penetration/security testing proportionate to risk, tenant isolation, load/performance, accessibility, restore drill, rollback, monitoring, alerting, incident runbooks, support, privacy/contract review, integration verification and owner UAT.
- Launch: controlled rollout, feature flags, smoke tests, migration checks, support coverage, client communication and stop/rollback criteria.
- Post-launch: error/latency/job queues, security events, access reviews, integration freshness, data quality, cost, AI quality/cost, user feedback, SLA, adoption, incidents, backups/restores and dependency vulnerabilities.
- Change/release: regression, migration rehearsal, compatibility, rollback, audit and post-change health checks.
- Offboarding: export, access revocation, token/session invalidation, queued-job handling, retention/legal hold, vendor access and deletion verification.

Every critical/high risk must have prevention, detection, containment, recovery, owner and evidence. “No known bug” is not proof of safety. Maintain a live known-issues register and postmortems.

## 101.13 Initial audit findings and reconciliation obligations

The 4.1.0 document contains a strong baseline, but the following must be explicitly reconciled before it is handed to Muse as the final operative build command:

- The document-wide rule says one canonical document and no competing architecture documents, while Section 98.4 and Section 100.14 reference a separate companion architecture/construction document. Verify whether it exists, migrate all accepted unique requirements into this master, then mark the companion as historical/derived or remove the reference only after verification. Do not delete source material prematurely.
- The existing prototype, TypeScript policy kernel, schema draft and architecture notes are not interchangeable with Muse's current repository. The canonical target repository must be selected by evidence; do not merge prototypes or assume they are the active product.
- Earlier service-disable language says history is retained, but client visibility was not explicit. Section 101.8 now defines the owner decision: hidden from the client after service termination, retained by the agency under policy.
- Earlier AI autonomy levels exist, but the skill-proficiency rubric and separation of skills/tools/permissions need implementation contracts and evaluation evidence.
- The exact hosting, identity provider, production database, object storage, queue/workflow engine, search, analytics, observability vendor and integration providers remain technology decisions until Muse's current codebase and operating constraints are audited.
- Legal entity, contract templates, data processing terms, retention durations, jurisdiction-specific privacy obligations, numeric SLO/RTO/RPO, budget limits and paid vendor approvals remain open owner/professional decisions; do not invent them.
- The document's sections and implementation-history entries must be checked against actual Library artifacts/repositories before being treated as current code truth.

## 101.14 Stop conditions for ChatGPT and Muse

Stop or mark blocked when:
- The active repository, branch, commit or environment is uncertain.
- A claim depends on a source that cannot be verified or whose version/jurisdiction is unclear.
- A critical/high tenant, permission, privacy, data-loss or external-side-effect test fails or is absent.
- A migration, rollback or backup restore path is unknown for a high-risk change.
- Secrets, real client data or credentials are exposed in an unsafe context.
- A requested action exceeds granted tool/account permissions or requires unavailable access.
- A provider API cannot perform the claimed operation or its terms/approval requirements are unknown.
- The implementation conflicts with an owner-approved decision or silently removes accepted scope.
- A production/high-impact action lacks explicit approval.

Do not invent evidence to unblock work. Explain the blocker and the smallest safe next step.

## 101.15 Research baseline references checked on 10 December 2026

These references inform this protocol; re-check current versions and applicability at implementation time:

- OWASP Top 10 for Agentic Applications 2026: https://genai.owasp.org/top-10-for-agentic-applications-2026/ — agent goal hijack, tool misuse, identity/privilege abuse, supply chain, unexpected code execution, memory/context poisoning, inter-agent communication, cascading failures, human-agent trust exploitation and rogue agents.
- OWASP Application Security Verification Standard 5.0.0: https://asvs.owasp.org/ — testable application security requirements; use the stable release rather than the continuously changing bleeding-edge branch.
- PostgreSQL Row Security Policies: https://www.postgresql.org/docs/current/ddl-rowsecurity.html — RLS policy behavior, default deny when enabled without policies, owner/superuser/BYPASSRLS caveats and operational subtleties.
- NIST AI RMF and Generative AI Profile: https://www.nist.gov/itl/ai-risk-management-framework and https://www.nist.gov/publications/artificial-intelligence-risk-management-framework-generative-artificial-intelligence — risk governance and lifecycle evaluation guidance; voluntary framework, not certification.
- Temporal Durable Execution: https://docs.temporal.io/durable-execution — durable workflow progress and recovery; adopt only if measured workflow complexity justifies its operational cost.
- OpenTelemetry: https://opentelemetry.io/docs/ — vendor-neutral traces, metrics and logs for observability.
- W3C WCAG 2.2: https://www.w3.org/TR/wcag/ — accessibility requirements; use as a testable design target, with human evaluation as well as automated checks.

## 101.16 Acceptance rule for this operating protocol

This section becomes owner-approved policy only when the Product Owner accepts it. Until then, use it as the working recommendation, clearly label provisional decisions and do not treat unapproved commercial/legal/irreversible choices as final.

### Change History

| Date | Version | Section | Change |
|---|---|---|---|
| 2026-12-10 | 4.2.0 | 101 | Added research and decision protocol; explicit ChatGPT/Muse/Owner responsibilities; owner-confirmed service termination visibility; skill registry and capability contracts; controlled AI autonomy; module lifecycle; Muse command/report/review loop; lifecycle and launch audits; reconciliation findings and current primary-source research baseline. |

---

# Appendix A — Muse audit vs repo (10 Dec 2026)

Adopted as canonical spec where it does not conflict with locked scope
(internal OS only, not SaaS; Super Admin controls integrations; client
data isolation; demo labelled; production BLOCK until live proof).

## Conflicts / notes
- Doc says owner review/acceptance pending; founder supplied it as master
  spec — treat as canonical working spec, OWNER_ACCEPTED still pending.
- Sections 97-101 describe artifacts/decisions not all present in this
  repo (dual-builder, local workflow foundation) — archival, verify
  before relying.
- Service catalogue wider than verified Mad Hunt services (6 + SEO/
  Podcast/WhatsApp); extra families are configurable, not claimed live.
- Roadmap phases differ from earlier D-04 8 phases; use this doc's
  phase gates, keep critical path: CI green -> hosted DB/Keycloak ->
  one client workflow.

## Gaps vs repo (priority)
1. CI: GREEN verified run #4 commit 5a93336, https://github.com/somilsharma2000/mad-hunt-media-os/actions/runs/48396444252 (guards/typecheck-build/proofs/test pass).
2. Real Keycloak login/MFA, hosted Postgres RLS proof, DB-backed core.
3. Projects section not built; dummy/in-memory domain repository.
4. Playwright E2E NOT-RUN; backup restore drill not proven.
5. Razorpay/GST CA sign-off, real notifications, OAuth verification.

# Appendix B — External Actions / Content / Publishing Control

Human control first: no external publish, message, ad or payment without
explicit authorization. Approval is version-specific (edit after approval
voids it). Scheduling is not publishing. Granular server-side permissions
per action/channel/client. Emergency stop must halt queued external
actions. Every external action audit-logged (who, what version, channel,
when, result). 18 acceptance tests required before enabling any live
external channel.

Existing partial controls: report publish gate (approved version,
maker != publisher, audit), power grants with suspend kill-switch,
fail-closed OAuth slots, notification quiet hours/DLQ design.
Implemented (mock-only, no live channel): unified gate
apps/api/src/external-actions/ + emergency stop + version-bound
approval; 19 local jest tests pass (pre-redefinition local mapping +
self/expired approval). Canonical PUB-01..18 acceptance matrix is
Appendix C; staging execution of that matrix is NOT_RUN.
Still missing: persisted stop/idempotency/audit in DB+worker, live
provider adapters (disabled), staging proof.

# Appendix C — Staging verification plan + PUB-01..18 (10 Dec 2026)

Verified state (Batch 1 reconcile, 10 Dec 2026): remote `main` HEAD
`c4db93210eb7ca6dab229de40de5da71615652c0` ("Action Centre redesign +
UX audit fixes"). Last CI run verified GREEN: run #4, commit
`5a93336cc8b12b2712f6c77ff4388f52c936dbaf`,
https://github.com/somilsharma2000/mad-hunt-media-os/actions/runs/48396444252
(guards/typecheck-build/proofs/test pass). CI green is necessary, not
production-ready. Runs after #4 are NOT claimed green in this document
until job-level results are verified; staging must deploy one immutable
SHA whose CI run is verified green at job level.
Production BLOCK. No live external calls, no prod secrets/data in staging.

## Staging infra, dependency order
1. GitHub staging environment + protected deployment (required checks, manual approval).
2. Separate staging hosting, DNS, TLS (staging subdomains only).
3. Hosted PostgreSQL 18: non-superuser app role, migrations, FORCE RLS, pooling concurrency proof (tenant A/B alternating).
4. Keycloak staging realm/client: PKCE, MFA, audience/azp pin, refresh/logout/revocation, disabled-user test.
5. API deploy + /health /ready probes.
6. Valkey/BullMQ workers: outbox/inbox, bounded retry, DLQ, emergency-stop check in worker.
7. Object storage staging bucket, tenant-scoped signed access.
8. Sandbox/mock integrations only; live channels disabled.
9. Synthetic multi-tenant fixtures (2 tenants, all roles).
10. One E2E client workflow: invite -> task -> submit -> client approval (exact version) -> ticket -> notification (mock/sandbox).
11. Monitoring/alerts, encrypted backup + isolated restore drill (measured RPO/RTO), rollback script tested.

Owner-provided prerequisites: Mumbai VPS/Coolify payment, DNS/Cloudflare
access, hardware MFA enrolment, WhatsApp WABA inventory or zero-confirmation.
Later: Razorpay test keys, OAuth app approvals, GSTIN/CA sign-off.

Risks/rollback: staging-only data; migrations forward-only with backup
before apply; rollback = redeploy previous image + restore staging DB
snapshot; never weaken CI/RLS guards for green.

## PUB-01..18 acceptance matrix (canonical, redefined 10 Dec 2026)

Environment rule: all 18 run against staging backend + database with
provider calls intercepted (mock) or sandbox-only. Server-side rejection
must be proven, not UI hiding. Blocked action = provider request count 0.
Evidence per test: ID, exact commit SHA, staging fixture IDs, actor
role/tenant/permission state, action attempted, expected vs actual,
DB state before/after, queue/outbox state before/after, provider
mock/sandbox request count, audit event reference, result
PASS/FAIL/BLOCKED/NOT_RUN. Activation rule: 18/18 PASS on the release
SHA + no open critical/high security finding + emergency stop verified
queued and in-flight + approval bound to immutable version + owner
explicitly authorizes the specific live channel/action. Any
failed/skipped/unrun test keeps the live publishing gate closed.
Local status: gate implemented mock-only, 19 local jest tests pass under
the pre-redefinition mapping; canonical matrix staging status NOT_RUN
for every row below (no staging DB/queue yet). No live channel enabled.

Common preconditions unless stated: synthetic tenants A and B, approved
immutable content version, connected mock account for the correct
tenant/channel, emergency stop off. DB/queue assertion shorthand:
"no job/outbox row created; audit denial row written" applies to every
rejection row.

| ID | Preconditions | Actor/tenant | Action | Expected result | DB/queue assertions | Provider req | Audit evidence | Status |
|---|---|---|---|---|---|---|---|---|
| PUB-01 | Approved content, mock account | User without publishing permission, A | Publish | Server rejects | No job/outbox row | 0 | Denial: actor, tenant, action, reason | NOT_RUN staging |
| PUB-02 | Content belongs to B | Publisher, A | Publish B's content | Denied, no cross-tenant data/side effect | No job; B rows unchanged | 0 | Denial with tenant mismatch | NOT_RUN staging |
| PUB-03 | Permission for channel X only | Publisher, A | Publish to channel Y | Channel authorization rejects | No job/outbox row | 0 | Denial: channel, permission state | NOT_RUN staging |
| PUB-04 | AI agent grant excludes action | AI agent, A | Action outside tool grant/autonomy | Rejected; agent cannot self-elevate | No job; grant unchanged | 0 | Denial: agent, tool, grant | NOT_RUN staging |
| PUB-05 | No valid approval | Publisher, A | Publish | Blocked | No job/outbox row | 0 | Denial: missing approval | NOT_RUN staging |
| PUB-06 | Approved v1, then edited to v2 | Publisher, A | Publish v2 on v1 approval | Approval invalid; v2 needs new approval | Approval row invalidated/expired; no job | 0 | Invalidation + denial, version/hash | NOT_RUN staging |
| PUB-07 | Maker created restricted work | Maker, A | Approve/publish own work | Separation of duties blocks | No approval transition; no job | 0 | Denial: maker=approver | NOT_RUN staging |
| PUB-08 | Queued; approval revoked/expired or approver authority lost | Worker, A | Execute queued action | Blocked at execution time | Job cancelled/blocked; no side effect | 0 | Execution-time denial, approval state | NOT_RUN staging |
| PUB-09 | Scheduled, not approved | Scheduler/worker, A | Scheduled time reached | Scheduling does not authorize publishing | Job blocked; content stays unpublished | 0 | Denial: schedule != approval | NOT_RUN staging |
| PUB-10 | Approved, outside allowed time/channel/client policy | Publisher/worker, A | Execute | Execution gate blocks | No job execution | 0 | Denial: policy violated | NOT_RUN staging |
| PUB-11 | Actions queued | Super Admin + worker, A | Activate emergency stop | All eligible queued actions halted | Jobs halted/cancelled per policy | 0 new | Stop activation + per-job halt | NOT_RUN staging |
| PUB-12 | Worker about to execute | Worker, A | Emergency stop lands pre-execution | Worker re-checks stop immediately before external call; no side effect | Job halted at gate | 0 | Stop check result at execution | NOT_RUN staging |
| PUB-13 | Same action submitted twice / duplicate job | Publisher + worker, A | Execute both | Idempotency: one external action only | One job effect; duplicate deduplicated | 1 total | Both attempts, same idempotency key | NOT_RUN staging |
| PUB-14 | Provider timeout after submission, result unknown | Worker, A | Retry decision | Ambiguous/reconciliation state; no blind retry | Job ambiguous; reconciliation queued | 1 until reconciled | Timeout + ambiguity record | NOT_RUN staging |
| PUB-15 | Transient failure, then permanent failure | Worker, A | Execute with retries | Bounded retry, then DLQ/escalation | Retry count bounded; DLQ entry | Bounded, recorded | Each attempt + DLQ/escalation | NOT_RUN staging |
| PUB-16 | OAuth token expired/revoked pre-publish | Worker, A | Execute | Blocked; reconnect required | Job blocked; connection flagged | 0 | Denial: token state, no token value | NOT_RUN staging |
| PUB-17 | Successful, rejected, stopped, failed actions exist | Auditor/Super Admin | Inspect audit records | Actor, tenant, action, channel, content version, approval, timestamps, result all present | Audit rows immutable/tamper-evident | n/a | The records themselves | NOT_RUN staging |
| PUB-18 | Client user, direct API/queue/alternate endpoint | Client, A | Bypass agency workflow to publish/control campaign | Denied and audited; no bypass | No job/outbox row | 0 | Denial: endpoint, actor, tenant | NOT_RUN staging |


---

# Appendix D — Current launch implementation baseline (11 December 2026)

**Purpose:** Translate the existing product specification into an evidence-based launch decision. This appendix updates this same canonical master document; it does not create a competing specification.

## D.1 Audited repository and CI evidence

- Repository: `somilsharma2000/mad-hunt-media-os` (visibility observed as public during this audit; owner must confirm whether public source disclosure is intentional).
- Audited base: `main` at commit `9027d44b0efa821b1c84cfd6451bb02709dd9652`.
- GitHub Actions run #9 for that exact commit: overall success. Jobs that passed: `guards`, `typecheck-build`, `test`, `proofs`.
- Jobs skipped: `smoke-load-health`, `real-build-guards`. A skipped job is NOT evidence of a pass.
- Evidence: https://github.com/somilsharma2000/mad-hunt-media-os/actions/runs/48410861239.
- A dedicated hardening branch was created: `launch-hardening/2026-12-11`. Changes on that branch are proposals until independently reviewed and merged.

## D.2 Launch blockers — must close before real-client production use

| ID | Blocker | Required closure evidence |
|---|---|---|
| L-01 | Real identity and session lifecycle not proven; Keycloak deployment/spike and revocation must be completed | Real login for each role, MFA/step-up for privileged actions, revoked-session test returns 401, recovery and logout tested |
| L-02 | Hosted API, PostgreSQL and Valkey deployment not proven | Production-like staging URLs, health/readiness, TLS, secrets, DB connectivity, queue worker and restart/recovery evidence |
| L-03 | Strict real-build guards are skipped in ordinary CI and have not passed | Remove demo role self-selection and demo seed from production artifact; strict guards pass without weakening them |
| L-04 | Integration adapters are documented as stubs / NOT_CONNECTED | Each integration either works end-to-end with approved test account and scopes or is explicitly disabled and excluded from launch scope; no fake Connected state |
| L-05 | Database release and recovery safety not fully proven | Real PostgreSQL migration deploy, backup from independent storage, timed restore to a second host, integrity and tenant-isolation checks |
| L-06 | Full browser/mobile acceptance not proven | Playwright tests for critical flows, role-by-role browser acceptance, real phone/tablet checks, screenshots/traces and no critical overflow/accessibility failures |
| L-07 | Production monitoring and incident response not proven | API/web/worker/DB monitoring, actionable alerts, log redaction, incident runbook and tested alert delivery |
| L-08 | Production rollback not rehearsed | Rehearsed application rollback and database-compatible recovery plan; rollback evidence recorded |
| L-09 | Financial and external side effects require controlled validation | Razorpay sandbox webhook/replay/idempotency tests, invoice reconciliation, no real payment or bulk message during tests |
| L-10 | Current deployment state is not independently confirmed in this audit | Verify Vercel deployment ID, target, domain/SSO, env configuration and exact deployed commit; never infer from an old DEPLOY.md entry |
| L-11 | Public repository visibility | Owner confirms public visibility is intentional or changes repository access before sensitive operational details/configuration are added |
| L-12 | Legal/accounting acceptance | Qualified CA/legal review of GST treatment, contracts, privacy/DPDP obligations, retention and incident obligations before real client onboarding |

## D.3 Known implementation gaps carried forward

The following items are explicitly recorded in repository evidence and must not be silently treated as complete:
- Keycloak session revocation placeholder (G-3).
- Break-glass instant alerting not wired (G-4).
- Account Manager decision-rights matrix and corresponding assertions incomplete (G-5).
- Preview read-only enforcement incomplete in legacy mutation services (G-13).
- Account Manager dashboard still specification-only (G-14).
- Client invoice/renewal recipient resolution incomplete (G-15).
- Integrations are stubs; queue workers are not yet implemented according to README status.
- No claim of complete UI/backend wiring from route count or build success alone.

Re-audit each item against code before changing it; historical gap IDs may have been closed by later commits. If closed, attach current code/test evidence and update the status rather than deleting the history.

## D.4 Implementation and change safety

1. All changes are made on a non-production branch and proposed through pull requests.
2. Never push changes directly to `main` or `master` as part of an autonomous repair.
3. Never run production migrations, real payments, public publishing, bulk client communications, destructive deletes or credential rotation autonomously.
4. Never weaken or delete a failing guard to obtain a green result. Fix the underlying defect or document a genuinely approved exception.
5. Preserve current application behavior unless a requirement or verified defect justifies the change.
6. Each fix must include a reproducer, root cause, minimal patch, regression test, before/after evidence and independent review.
7. Keep secrets out of code, prompts, logs, artifacts and test fixtures.
8. Mark every test `PASS`, `FAIL`, `BLOCKED`, `NOT_RUN` or `PARTIAL`; never convert skipped to passed.

## D.5 Release gates

A production candidate is eligible for owner review only when all critical gates have evidence:
- Requirements and route-to-UI/API/database/permission traceability complete for the launch scope.
- Real auth, session revocation and role/tenant isolation pass against real PostgreSQL.
- Strict real-build guards pass.
- All launch-scope integrations are verified or explicitly disabled.
- Critical agency workflows pass end-to-end for Super Admin, Admin, Account Manager, Team and Client.
- Finance/webhook/idempotency paths pass in sandbox.
- Browser/mobile, accessibility and performance acceptance pass.
- Backup restore and rollback are rehearsed.
- Monitoring, alert delivery and incident runbooks are operational.
- No unresolved Critical/High security findings or known data-loss risks.
- Owner and required professional reviewers accept the release.

## D.6 Launch scope discipline

Do not make every possible integration or advanced module a launch prerequisite if it can be safely disabled. Define a minimum viable real-business launch scope, make disabled capabilities visibly unavailable, and do not represent them as working. Core client isolation, authentication, client onboarding, service configuration, project/task delivery, approvals, communication, billing records, audit and recovery are not optional for a real-client launch.

## D.7 Current decision

**PRODUCTION LAUNCH: BLOCKED.** This is a factual status based on missing evidence, not a judgement that the product cannot be launched later. Preview/demo use may continue only with explicit demo labelling, restricted access and no real client data, real money or production credentials.

