// apps/api/test/assignment-comms.spec.ts
// Founder elaboration (7 Dec 2026): Super Admin assignment, in-OS comms,
// notifications/reminders/automation, docs vault.
// PURE-function tests: no DB, no live WhatsApp, no live e-sign. A failure
// here blocks the release, like the isolation suite.
import { assertAssignmentValid, assertValidTaskPriority } from "../src/assignments/assignment-rules";
import { canAccessThread, assertThreadAccess, assertThreadScopeBelongsToTenant } from "../src/comms/thread-scope";
import { resolveWhatsAppTenant, isDuplicateInbound, sendWhatsAppMessage, handleWhatsAppInbound } from "../src/comms/whatsapp-channel";
import { buildNotificationDrafts, preferenceAllows, buildDedupeKey } from "../src/notifications/notification-engine";
import type { EngineInputs } from "../src/notifications/notification-engine";
import { vaultAccessActive, canReadVaultDocument, assertVaultVersionAccess, nextVaultVersion } from "../src/vault/vault-access";
import { requestSignature, isValidSignatureRecord } from "../src/vault/esign.stub";

const NOW = new Date("2026-12-07T19:00:00+05:30");

describe("Assignment — no silent reassign", () => {
  it("REASSIGN without a handover note is blocked", () => {
    expect(() =>
      assertAssignmentValid({ action: "REASSIGN", fromUserId: "seo-1", toUserId: "seo-2", actedById: "sa" }),
    ).toThrow(/Silent reassign blocked.*handover note/);
    expect(() =>
      assertAssignmentValid({ action: "REASSIGN", fromUserId: "seo-1", toUserId: "seo-2", actedById: "sa", handoverNote: "   " }),
    ).toThrow(/handover note/);
  });

  it("REASSIGN to the same member is blocked — a no-op pretending to be a handover", () => {
    expect(() =>
      assertAssignmentValid({ action: "REASSIGN", fromUserId: "seo-1", toUserId: "seo-1", actedById: "sa", handoverNote: "done, pending X" }),
    ).toThrow(/same member/);
  });

  it("UNASSIGN without a handover note is blocked; with a note it passes", () => {
    expect(() =>
      assertAssignmentValid({ action: "UNASSIGN", fromUserId: "seo-1", toUserId: null, actedById: "sa" }),
    ).toThrow(/handover note/);
    expect(() =>
      assertAssignmentValid({ action: "REASSIGN", fromUserId: "seo-1", toUserId: "seo-2", actedById: "sa", handoverNote: "Done: audit. Pending: keywords. Files in Drive /SEO-A." }),
    ).not.toThrow();
    expect(() =>
      assertAssignmentValid({ action: "UNASSIGN", fromUserId: "seo-1", toUserId: null, actedById: "sa", handoverNote: "Paused: client asked to hold. Resume point: keyword list." }),
    ).not.toThrow();
  });

  it("UNASSIGN with a new holder is refused — that is a REASSIGN, and it needs the reassign path", () => {
    expect(() =>
      assertAssignmentValid({ action: "UNASSIGN", fromUserId: "seo-1", toUserId: "seo-2", actedById: "sa", handoverNote: "x" }),
    ).toThrow(/no new holder/);
  });

  it("task priorities are validated: LOW/MEDIUM/HIGH/URGENT only", () => {
    expect(assertValidTaskPriority("URGENT")).toBe("URGENT");
    expect(() => assertValidTaskPriority("ASAP")).toThrow(/Invalid task priority/);
  });
});

describe("Threads — isolation per client", () => {
  const threadA = { id: "th-1", tenantId: "tenant-a", scopeType: "TASK" as const, scopeId: "t1", participantUserIds: ["seo-1", "am-1"] };

  it("a member outside the thread's tenant cannot read it — even if they are a participant elsewhere", () => {
    expect(canAccessThread({ memberId: "seo-1", role: "TEAM", accessibleTenantIds: ["tenant-b"], thread: threadA })).toBe(false);
    expect(() => assertThreadAccess({ memberId: "seo-1", role: "TEAM", accessibleTenantIds: ["tenant-b"], thread: threadA })).toThrow(/DENIED/);
  });

  it("a member in the tenant but not a participant cannot read it (Super Admin/Admin excepted)", () => {
    expect(canAccessThread({ memberId: "seo-9", role: "TEAM", accessibleTenantIds: ["tenant-a"], thread: threadA })).toBe(false);
    expect(canAccessThread({ memberId: "sa", role: "SUPER_ADMIN", accessibleTenantIds: null, thread: threadA })).toBe(true);
    expect(canAccessThread({ memberId: "seo-1", role: "TEAM", accessibleTenantIds: ["tenant-a"], thread: threadA })).toBe(true);
  });

  it("a CLIENT user only touches their own tenant's threads they participate in", () => {
    expect(canAccessThread({ memberId: "client-a", role: "CLIENT", accessibleTenantIds: ["tenant-a"], thread: { ...threadA, participantUserIds: ["client-a"] } })).toBe(true);
    expect(canAccessThread({ memberId: "client-b", role: "CLIENT", accessibleTenantIds: ["tenant-b"], thread: threadA })).toBe(false);
  });

  it("a thread whose scope belongs to another client cannot be created", () => {
    expect(() => assertThreadScopeBelongsToTenant({ scopeType: "TASK", scopeTenantId: "tenant-b", threadTenantId: "tenant-a" })).toThrow(/another client/);
    expect(() => assertThreadScopeBelongsToTenant({ scopeType: "TASK", scopeTenantId: null, threadTenantId: "tenant-a" })).toThrow(/does not exist/);
    expect(() => assertThreadScopeBelongsToTenant({ scopeType: "TASK", scopeTenantId: "tenant-a", threadTenantId: "tenant-a" })).not.toThrow();
  });
});

describe("WhatsApp channel — writeback mapping", () => {
  const mappings = [
    { externalAccountId: "waba-a", tenantId: "tenant-a" },
    { externalAccountId: "waba-b", tenantId: "tenant-b" },
  ];

  it("an inbound message resolves to exactly one tenant", () => {
    expect(resolveWhatsAppTenant(mappings, "waba-a")).toBe("tenant-a");
  });

  it("an unmapped number is REFUSED, never guessed into a client thread", () => {
    expect(() => resolveWhatsAppTenant(mappings, "waba-unknown")).toThrow(/no client mapping/);
  });

  it("an ambiguous mapping (one number → two clients) is REFUSED, never guessed", () => {
    const ambiguous = [...mappings, { externalAccountId: "waba-a", tenantId: "tenant-b" }];
    expect(() => resolveWhatsAppTenant(ambiguous, "waba-a")).toThrow(/maps to 2 clients/);
  });

  it("a redelivered webhook is a duplicate, never a second row", () => {
    expect(isDuplicateInbound(["wamid-1", "wamid-2"], "wamid-1")).toBe(true);
    expect(isDuplicateInbound(["wamid-1"], "wamid-3")).toBe(false);
  });

  it("the adapter is a stub: send and inbound both throw NOT_CONNECTED, no message moves", async () => {
    await expect(sendWhatsAppMessage({ to: "+91", templateName: "t", tenantId: "tenant-a", threadId: "th-1" })).rejects.toThrow(/NOT_CONNECTED/);
    await expect(handleWhatsAppInbound({})).rejects.toThrow(/NOT_CONNECTED/);
  });
});

describe("Notifications — wrong-client delivery blocked", () => {
  function inputs(): EngineInputs {
    return {
      now: NOW,
      tasks: [
        { id: "t1", tenantId: "tenant-a", title: "Overdue SEO task", dueDate: new Date("2026-12-06T00:00:00Z"), status: "IN_PROGRESS", assigneeUserIds: ["seo-1"] },
        { id: "t2", tenantId: "tenant-b", title: "Due soon task B", dueDate: new Date("2026-12-08T00:00:00Z"), status: "TODO", assigneeUserIds: ["seo-1"] },
      ],
      approvals: [],
      waitingTickets: [],
      connections: [],
      invoices: [],
      contracts: [],
      recipients: [
        { userId: "seo-1", tenantScope: ["tenant-a"], role: "TEAM", prefs: [] },
        { userId: "client-b", tenantScope: ["tenant-b"], role: "CLIENT", prefs: [] },
      ],
    };
  }

  it("a notification about client A is never drafted for a member scoped to client B only", () => {
    const drafts = buildNotificationDrafts(inputs());
    const forSeo = drafts.filter((d) => d.userId === "seo-1");
    expect(forSeo.length).toBeGreaterThan(0);
    expect(forSeo.every((d) => d.tenantId === "tenant-a")).toBe(true);
    // seo-1 is assigned to t2 (tenant-b) but has no tenant-b scope: no draft.
    expect(forSeo.some((d) => d.tenantId === "tenant-b")).toBe(false);
  });

  it("a CLIENT recipient only ever receives their own tenant's notifications", () => {
    const drafts = buildNotificationDrafts({
      ...inputs(),
      waitingTickets: [{ id: "tk-1", tenantId: "tenant-a", title: "Need logo", status: "WAITING_ON_CLIENT", updatedAt: new Date("2026-12-04T00:00:00Z"), assigneeUserIds: [] }],
    });
    const forClientB = drafts.filter((d) => d.userId === "client-b");
    expect(forClientB).toEqual([]);
  });

  it("a disabled preference suppresses the outbound channel but never the in-app record", () => {
    const prefs = [{ category: "OVERDUE" as const, channel: "WHATSAPP" as const, enabled: false }];
    expect(preferenceAllows(prefs, "OVERDUE", "WHATSAPP")).toBe(false);
    expect(preferenceAllows(prefs, "OVERDUE", "EMAIL")).toBe(true);
    expect(preferenceAllows(prefs, "OVERDUE", "IN_APP")).toBe(true);
  });

  it("dedupe keys are stable per category + subject + day, so a re-run is a no-op", () => {
    expect(buildDedupeKey("OVERDUE", "task-t1", NOW)).toBe(buildDedupeKey("OVERDUE", "task-t1", NOW));
    expect(buildDedupeKey("OVERDUE", "task-t1", NOW)).not.toBe(buildDedupeKey("OVERDUE", "task-t2", NOW));
    expect(buildDedupeKey("OVERDUE", "task-t1", NOW)).not.toBe(buildDedupeKey("DUE_SOON", "task-t1", NOW));
  });
});

describe("Docs vault — version access after revoke", () => {
  const liveGrant = { id: "v1", documentId: "doc-1", userId: "seo-1", grantedAt: new Date("2026-12-01T00:00:00Z"), expiresAt: null, revokedAt: null, revokeReason: null };

  it("a live grant reads; a revoked grant does not — even for a version read yesterday", () => {
    expect(canReadVaultDocument([liveGrant], { userId: "seo-1", documentId: "doc-1", role: "TEAM", now: NOW })).toBe(true);
    const revoked = { ...liveGrant, revokedAt: NOW, revokeReason: "offboarded" };
    expect(vaultAccessActive(revoked, NOW)).toBe(false);
    expect(canReadVaultDocument([revoked], { userId: "seo-1", documentId: "doc-1", role: "TEAM", now: NOW })).toBe(false);
    expect(() => assertVaultVersionAccess([revoked], { userId: "seo-1", documentId: "doc-1", version: 2, role: "TEAM", now: NOW })).toThrow(/DENIED/);
  });

  it("an expired grant stops working; a grant for another document does not transfer", () => {
    const expired = { ...liveGrant, expiresAt: new Date("2026-12-06T00:00:00Z") };
    expect(canReadVaultDocument([expired], { userId: "seo-1", documentId: "doc-1", role: "TEAM", now: NOW })).toBe(false);
    expect(canReadVaultDocument([liveGrant], { userId: "seo-1", documentId: "doc-2", role: "TEAM", now: NOW })).toBe(false);
    expect(canReadVaultDocument([liveGrant], { userId: "design-1", documentId: "doc-1", role: "TEAM", now: NOW })).toBe(false);
  });

  it("client assignment is NOT vault access: assigned to the client still cannot read without a grant", () => {
    expect(canReadVaultDocument([], { userId: "seo-1", documentId: "doc-1", role: "TEAM", now: NOW })).toBe(false);
  });

  it("versions are append-only: next version is always current + 1, never a reuse", () => {
    expect(nextVaultVersion(1)).toBe(2);
    expect(nextVaultVersion(3)).toBe(4);
    expect(() => nextVaultVersion(0)).toThrow(/start at 1/);
  });

  it("e-sign is a stub: requesting a signature throws, and a signature without a provider id + version is invalid", () => {
    expect(() => requestSignature({ documentId: "doc-1", version: 2, signerUserId: "client-a", signerEmail: "a@example.com" })).toThrow(/ESIGN_NOT_CONFIGURED/);
    expect(isValidSignatureRecord({ providerSignatureId: null, signedVersion: 2, documentVersion: 2 })).toBe(false);
    expect(isValidSignatureRecord({ providerSignatureId: "sig-1", signedVersion: 1, documentVersion: 2 })).toBe(false);
    expect(isValidSignatureRecord({ providerSignatureId: "sig-1", signedVersion: 2, documentVersion: 2 })).toBe(true);
  });
});
