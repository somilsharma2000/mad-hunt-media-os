// Appendix B acceptance tests 1-18: unified external-action gate,
// emergency stop, version-bound approval. Fake executors only; no live
// channel is enabled or claimed.
import {
  EmergencyStop,
  ExternalActionGate,
  approvalAfterEdit,
  type ExternalActionRequest,
  type ExternalActor,
} from "../src/external-actions/external-action-gate";

const NOW = new Date("2026-12-10T12:00:00Z");
const publisher: ExternalActor = {
  id: "op-1", kind: "human", role: "TEAM",
  permissions: ["content.publish", "message.send", "campaign.launch", "payment.execute"],
};
const sa: ExternalActor = {
  id: "sa-1", kind: "human", role: "SUPER_ADMIN", permissions: [],
};

function req(patch: Partial<ExternalActionRequest> = {}): ExternalActionRequest {
  return {
    kind: "content.publish",
    tenantId: "client-a",
    resourceId: "post-1",
    version: 3,
    payloadHash: "hash-v3",
    platform: "instagram",
    accountId: "ig-a",
    accountTenantId: "client-a",
    connectionStatus: "CONNECTED",
    resourceStatus: "SCHEDULED",
    executionAuthorized: true,
    idempotencyKey: "key-1",
    approval: {
      id: "ap-1", tenantId: "client-a", resourceId: "post-1", version: 3,
      payloadHash: "hash-v3", approvedBy: "client-approver", makerId: "maker-1",
      status: "APPROVED",
    },
    ...patch,
  };
}

describe("Appendix B external-action gate (18 acceptance tests)", () => {
  it("1. AI generates but cannot publish", () => {
    const g = new ExternalActionGate();
    const ai: ExternalActor = { id: "ai-1", kind: "ai_agent", role: "TEAM", permissions: ["content.publish"] };
    expect(g.authorize(ai, req(), NOW).allowed).toBe(false);
  });

  it("2. employee without publishing permission cannot publish", () => {
    const g = new ExternalActionGate();
    const emp: ExternalActor = { id: "e-1", kind: "human", role: "TEAM", permissions: ["content.create"] };
    expect(g.authorize(emp, req(), NOW).allowed).toBe(false);
  });

  it("3. client cannot publish directly", () => {
    const g = new ExternalActionGate();
    const client: ExternalActor = { id: "c-1", kind: "client", role: "CLIENT", permissions: ["content.publish"], tenantId: "client-a" };
    expect(g.authorize(client, req(), NOW).allowed).toBe(false);
  });

  it("4. Client A cannot use Client B account", () => {
    const g = new ExternalActionGate();
    expect(g.authorize(publisher, req({ accountTenantId: "client-b" }), NOW).allowed).toBe(false);
  });

  it("5. draft cannot bypass approval", () => {
    const g = new ExternalActionGate();
    expect(g.authorize(publisher, req({ resourceStatus: "DRAFT", approval: null }), NOW).allowed).toBe(false);
  });

  it("6. editing approved content invalidates approval (version + hash)", () => {
    const g = new ExternalActionGate();
    expect(g.authorize(publisher, req({ version: 4 }), NOW).allowed).toBe(false);
    expect(g.authorize(publisher, req({ payloadHash: "hash-edited" }), NOW).allowed).toBe(false);
    const a = req().approval!;
    expect(approvalAfterEdit(a, 4, "hash-v3")).toBe("EXPIRED");
    expect(approvalAfterEdit(a, 3, "hash-v3")).toBe("APPROVED");
  });

  it("7. revoked approval blocks scheduled execution", () => {
    const g = new ExternalActionGate();
    const r = req();
    r.approval = { ...r.approval!, status: "REVOKED" };
    expect(g.authorize(publisher, r, NOW).allowed).toBe(false);
  });

  it("8. cancelled content does not publish", () => {
    const g = new ExternalActionGate();
    expect(g.authorize(publisher, req({ resourceStatus: "CANCELLED" }), NOW).allowed).toBe(false);
  });

  it("9. expired OAuth token blocks execution safely", () => {
    const g = new ExternalActionGate();
    expect(g.authorize(publisher, req({ connectionStatus: "EXPIRED" }), NOW).allowed).toBe(false);
  });

  it("10. API timeout does not cause duplicate posts", async () => {
    const g = new ExternalActionGate();
    let calls = 0;
    const exec = async () => { calls += 1; throw Object.assign(new Error("t"), { code: "TIMEOUT" }); };
    const first = await g.execute(publisher, req(), exec, NOW);
    expect(first.status).toBe("AMBIGUOUS");
    const retry = await g.execute(publisher, req(), exec, NOW);
    expect(retry.status).toBe("BLOCKED");
    expect(calls).toBe(1);
  });

  it("11. platform rate limits handled without consuming key", async () => {
    const g = new ExternalActionGate();
    const limited = async () => { throw Object.assign(new Error("429"), { status: 429 }); };
    expect((await g.execute(publisher, req(), limited, NOW)).status).toBe("RATE_LIMITED");
    const ok = async () => "posted";
    expect((await g.execute(publisher, req(), ok, NOW)).status).toBe("EXECUTED");
  });

  it("12. wrong account mapping blocks execution", () => {
    const g = new ExternalActionGate();
    expect(g.authorize(publisher, req({ accountId: "ig-b", accountTenantId: "client-b" }), NOW).allowed).toBe(false);
  });

  it("13. emergency stop blocks pending jobs (global/tenant/platform, SA only)", async () => {
    const stop = new EmergencyStop();
    const g = new ExternalActionGate(stop);
    expect(stop.set(publisher, "global").allowed).toBe(false);
    expect(stop.set(sa, "tenant", "client-a").allowed).toBe(true);
    let calls = 0;
    const res = await g.execute(publisher, req(), async () => { calls += 1; return "x"; }, NOW);
    expect(res.status).toBe("BLOCKED");
    expect(calls).toBe(0);
    expect(stop.clear(sa, "tenant", "client-a").allowed).toBe(true);
    expect(g.authorize(publisher, req(), NOW).allowed).toBe(true);
  });

  it("14. compromised/revoked account cannot execute new jobs", () => {
    const g = new ExternalActionGate();
    expect(g.authorize(publisher, req({ connectionStatus: "REVOKED" }), NOW).allowed).toBe(false);
  });

  it("15. unauthorized agent tool calls rejected server-side", () => {
    const g = new ExternalActionGate();
    const agent: ExternalActor = { id: "ai-2", kind: "ai_agent", role: "SUPER_ADMIN", permissions: ["content.publish"] };
    expect(g.authorize(agent, req(), NOW).allowed).toBe(false);
  });

  it("16. audit logs capture success and denied attempts", async () => {
    const g = new ExternalActionGate();
    await g.execute(publisher, req(), async () => "ok", NOW);
    g.authorize(publisher, req({ idempotencyKey: "k2", executionAuthorized: false }), NOW);
    expect(g.audit.some((e) => e.allowed)).toBe(true);
    expect(g.audit.some((e) => !e.allowed && e.reasons.length > 0)).toBe(true);
  });

  it("17. scheduling alone is not authorization; terminated service blocks", () => {
    const g = new ExternalActionGate();
    // Scheduled + approved but no execution authorization => blocked.
    expect(g.authorize(publisher, req({ executionAuthorized: false }), NOW).allowed).toBe(false);
    // Service termination modelled as paused resource + revoked approval:
    // execution blocked, records retained (gate never deletes).
    const r = req({ resourceStatus: "PAUSED" });
    r.approval = { ...r.approval!, status: "REVOKED" };
    expect(g.authorize(publisher, r, NOW).allowed).toBe(false);
  });

  it("18. failed publishing reported accurately, safe recovery with new key", async () => {
    const g = new ExternalActionGate();
    const fail = async () => { throw new Error("platform 500"); };
    const res = await g.execute(publisher, req(), fail, NOW);
    expect(res.status).toBe("BLOCKED");
    if (res.status !== "EXECUTED") expect(res.reasons.join(" ")).toContain("platform 500");
    const ok = async () => "posted";
    expect((await g.execute(publisher, req({ idempotencyKey: "key-2" }), ok, NOW)).status).toBe("EXECUTED");
    // Duplicate of a successful key is blocked.
    expect((await g.execute(publisher, req({ idempotencyKey: "key-2" }), ok, NOW)).status).toBe("BLOCKED");
  });

  it("self-approval and expired approval are blocked", () => {
    const g = new ExternalActionGate();
    const r = req();
    r.approval = { ...r.approval!, approvedBy: "maker-1" };
    expect(g.authorize(publisher, r, NOW).allowed).toBe(false);
    const r2 = req();
    r2.approval = { ...r2.approval!, expiresAt: "2026-12-10T11:00:00Z" };
    expect(g.authorize(publisher, r2, NOW).allowed).toBe(false);
  });
});
