// R27-E delivery slots / outbox processor / token encryption / worker.
// Core honesty law under test: NOT_CONNECTED never becomes SENT/DELIVERED,
// setup-pending never burns attempts or dead-letters, token encryption
// fails closed without a key, stale worker leases cannot complete.
import { randomBytes } from "node:crypto";
import { createDeliveryProviderRegistry, type DeliveryRequest } from "../src/notifications/delivery-providers";
import { OutboxDeliveryProcessor } from "../src/notifications/delivery-processor";
import { NotificationOutbox } from "../src/notifications/outbox";
import { TokenEncryption, tokenAadContext } from "../src/security/token-encryption";
import { WorkerLeaseManager } from "../src/jobs/worker-lease";
import { WorkerRunner, workerQueueStatus } from "../src/worker/worker-runner";
import { workerStatusReport } from "../src/worker/worker-main";

const SA = { id: "sa-1", role: "SUPER_ADMIN" as const };
const ADMIN = { id: "admin-1", role: "ADMIN" as const };
// Mon 2026-12-07 10:00 IST = 04:30Z (inside staff+client windows)
let clock = new Date("2026-12-07T04:30:00.000Z");
const now = () => new Date(clock);
const req = (channel: DeliveryRequest["category"] = "INVOICE_DUE"): DeliveryRequest => ({
  dedupeKey: "k1", tenantId: "client-a", recipientId: "u1",
  destination: "dest", category: channel, title: "t", body: "b",
});

describe("delivery provider slots (NOT_CONNECTED, never fake sent)", () => {
  it("all three slots NOT_CONNECTED with missing config named", async () => {
    const reg = createDeliveryProviderRegistry({});
    for (const s of reg.statusList()) {
      expect(s.connected).toBe(false); expect(s.state).toBe("NOT_CONNECTED");
      expect(s.missingConfig.length).toBeGreaterThan(0);
    }
    for (const slot of [reg.email, reg.whatsapp, reg.push]) {
      const r = await slot.deliver(req());
      expect(r.state).toBe("NOT_CONNECTED");
      expect(r).not.toHaveProperty("providerRef");
    }
  });
  it("credentials present still NOT_CONNECTED (no verified adapter)", async () => {
    const reg = createDeliveryProviderRegistry({
      EMAIL_PROVIDER_API_KEY: "x", EMAIL_FROM_ADDRESS: "a@b.c",
      WHATSAPP_ACCESS_TOKEN: "x", WHATSAPP_PHONE_NUMBER_ID: "1", WHATSAPP_WABA_ID: "2",
      PUSH_PROVIDER_CREDENTIALS: "x",
    });
    for (const s of reg.statusList()) {
      expect(s.connected).toBe(false);
      expect(s.missingConfig).toEqual([]);
      expect(s.reason).toMatch(/no verified provider adapter/);
    }
    expect((await reg.email.deliver(req())).state).toBe("NOT_CONNECTED");
  });
});

describe("outbox delivery processor", () => {
  const base = {
    tenantId: "client-a", aggregateType: "Invoice", aggregateId: "inv-1",
    type: "INVOICE_DUE" as const, recipientId: "client-a-user", recipientTenantId: "client-a",
    audience: "CLIENT" as const, payload: { title: "Due", body: "pay", destination: "x@y.z" },
  };
  const processor = (over: Partial<ConstructorParameters<typeof OutboxDeliveryProcessor>[0]> = {}) =>
    new OutboxDeliveryProcessor({
      registry: createDeliveryProviderRegistry({}), permissionRecheck: () => true, now, ...over,
    });

  it("EMAIL/WHATSAPP -> SETUP_PENDING visible, attempts not burned, not DLQ, SA requeue", async () => {
    clock = new Date("2026-12-07T04:30:00.000Z");
    const o = new NotificationOutbox(now);
    const e1 = o.enqueue({ ...base, channel: "EMAIL" }).event;
    const e2 = o.enqueue({ ...base, aggregateId: "inv-2", channel: "WHATSAPP" }).event;
    const result = await processor().process(o);
    expect(result.setupPending.sort()).toEqual([e1.id, e2.id].sort());
    expect(result.delivered).toEqual([]); expect(result.deadLettered).toEqual([]);
    const pending = o.setupPending(SA);
    expect(pending).toHaveLength(2);
    expect(pending[0].attempts).toBe(0);
    expect(pending[0].lastError).toMatch(/not connected/);
    expect(o.deadLetters(SA)).toEqual([]);
    expect(() => o.setupPending(ADMIN)).toThrow(/Super Admin only/);
    expect(() => o.requeueSetupPending(SA, e1.id, "")).toThrow(/reason/);
    expect(o.requeueSetupPending(SA, e1.id, "provider connected (test)").status).toBe("PENDING");
  });

  it("quiet hours defer before slot; CRITICAL token-expiry bypasses to slot (setup-pending)", async () => {
    clock = new Date("2026-12-08T20:30:00.000Z"); // 02:00 IST
    const o = new NotificationOutbox(now);
    // Enqueue-time routing already defers; force due to prove send-time check:
    const email = o.enqueue({ ...base, channel: "EMAIL" }).event;
    const crit = o.enqueue({
      tenantId: null, aggregateType: "Connection", aggregateId: "conn-1",
      type: "TOKEN_EXPIRY" as const, recipientId: "sa-1", recipientTenantId: null,
      audience: "SUPER_ADMIN" as const, channel: "EMAIL" as const, urgency: "P1" as const,
      payload: { destination: "sa@x.y" },
    }).event;
    // Move clock past enqueue deferral but still quiet (03:00 IST):
    clock = new Date("2026-12-08T21:30:00.000Z");
    const result = await processor().process(o);
    expect(result.deferred).toContain(email.id);
    expect(result.setupPending).toContain(crit.id);
    expect(result.delivered).toEqual([]);
  });

  it("permission revoked at send time -> suppressed/cancelled, slot never sends", async () => {
    clock = new Date("2026-12-07T04:30:00.000Z");
    const o = new NotificationOutbox(now);
    const e = o.enqueue({ ...base, channel: "EMAIL" }).event;
    const result = await processor({ permissionRecheck: () => false }).process(o);
    expect(result.cancelled).toEqual([e.id]);
    expect(o.list(SA, "CANCELLED")[0].cancelReason).toMatch(/Permission recheck/);
  });

  it("preference off suppresses actionable; IN_APP records only", async () => {
    clock = new Date("2026-12-07T04:30:00.000Z");
    const o = new NotificationOutbox(now);
    const email = o.enqueue({ ...base, channel: "EMAIL" }).event;
    const inApp = o.enqueue({ ...base, aggregateId: "inv-9", channel: "IN_APP" }).event;
    const result = await processor({ preferenceEnabled: () => false }).process(o);
    expect(result.cancelled).toEqual([email.id]);
    expect(result.delivered).toEqual([inApp.id]);
  });

  it("retryable provider failure retries then DLQs visibly; SA replay works", async () => {
    clock = new Date("2026-12-07T04:30:00.000Z");
    const failing = {
      channel: "EMAIL" as const,
      status: () => ({ connected: true, state: "CONNECTED" as const, reason: "test double", missingConfig: [] }),
      deliver: async () => ({ state: "FAILED" as const, channel: "EMAIL" as const, error: "provider 503 (test)", retryable: true }),
    };
    const reg = createDeliveryProviderRegistry({}, { EMAIL: failing });
    const o = new NotificationOutbox(now);
    const e = o.enqueue({ ...base, channel: "EMAIL" }).event;
    let result = await processor({ registry: reg }).process(o);
    expect(result.retried).toEqual([e.id]);
    for (let i = 0; i < 4; i++) {
      clock = new Date(clock.getTime() + 2 * 3_600_000);
      result = await processor({ registry: reg }).process(o);
    }
    expect(result.deadLettered).toEqual([e.id]);
    expect(o.deadLetters(SA)).toHaveLength(1);
    expect(o.deadLetters(SA)[0].lastError).toMatch(/provider 503/);
    o.replayDeadLetter(SA, e.id, "provider restored (test)");
    expect(o.list(SA)[0].status).toBe("PENDING");
  });

  it("sender claiming ok without providerRef is refused (no fake delivered)", async () => {
    const o = new NotificationOutbox(now);
    const e = o.enqueue({ ...base, channel: "IN_APP" }).event;
    const result = await o.processDueAsync(async () => ({ ok: true as const, providerRef: "" }));
    expect(result.delivered).toEqual([]);
    expect(result.deadLettered).toEqual([e.id]);
  });
});

describe("token encryption AES-256-GCM fail-closed", () => {
  const keyB64 = randomBytes(32).toString("base64");
  const aad = tokenAadContext("conn-1", "client-a");
  it("roundtrip; envelope fits ciphertext+nonce columns; nonce unique", () => {
    const enc = TokenEncryption.fromEnv({ TOKEN_ENCRYPTION_KEY: keyB64 });
    const a = enc.encrypt("secret-token-value", aad);
    const b = enc.encrypt("secret-token-value", aad);
    expect(a.nonce).toHaveLength(12);
    expect(a.ciphertext[0]).toBe(1);
    expect(a.ciphertext.toString("utf8")).not.toContain("secret-token-value");
    expect(a.nonce.equals(b.nonce)).toBe(false);
    expect(enc.decrypt(a, aad)).toBe("secret-token-value");
  });
  it("absent/short/malformed key fails closed, no plaintext fallback", () => {
    expect(() => TokenEncryption.fromEnv({})).toThrow(/NOT_CONFIGURED|not set/);
    expect(() => TokenEncryption.fromEnv({ TOKEN_ENCRYPTION_KEY: "short" })).toThrow(/32-byte/);
    expect(() => TokenEncryption.fromEnv({ TOKEN_ENCRYPTION_KEY: randomBytes(16).toString("base64") })).toThrow(/32-byte/);
    expect(TokenEncryption.status({}).state).toBe("NOT_CONFIGURED");
    expect(TokenEncryption.status({ TOKEN_ENCRYPTION_KEY: keyB64 }).state).toBe("CONFIGURED");
    expect(TokenEncryption.status({ TOKEN_ENCRYPTION_KEY: keyB64 }).reason).not.toContain(keyB64);
  });
  it("tamper, wrong key, wrong AAD (row swap) all fail decryption", () => {
    const enc = TokenEncryption.fromEnv({ TOKEN_ENCRYPTION_KEY: keyB64 });
    const m = enc.encrypt("tok", aad);
    const tampered = { ciphertext: Buffer.from(m.ciphertext), nonce: m.nonce };
    tampered.ciphertext[tampered.ciphertext.length - 1] ^= 1;
    expect(() => enc.decrypt(tampered, aad)).toThrow(/decryption failed/i);
    const other = TokenEncryption.fromEnv({ TOKEN_ENCRYPTION_KEY: randomBytes(32).toString("base64") });
    expect(() => other.decrypt(m, aad)).toThrow(/decryption failed/i);
    expect(() => enc.decrypt(m, tokenAadContext("conn-2", "client-a"))).toThrow(/decryption failed/i);
    expect(() => enc.decrypt(m, tokenAadContext("conn-1", "client-b"))).toThrow(/decryption failed/i);
  });
  it("hex key accepted; previous key decrypts during rotation, new writes use current", () => {
    const oldKey = randomBytes(32);
    const oldEnc = new TokenEncryption(oldKey);
    const m = oldEnc.encrypt("tok", aad);
    const rotated = TokenEncryption.fromEnv({
      TOKEN_ENCRYPTION_KEY: randomBytes(32).toString("hex"),
      TOKEN_ENCRYPTION_KEY_PREVIOUS: oldKey.toString("base64"),
    });
    expect(rotated.decrypt(m, aad)).toBe("tok");
    const fresh = rotated.encrypt("tok2", aad);
    expect(() => oldEnc.decrypt(fresh, aad)).toThrow(/decryption failed/i);
    expect(rotated.decrypt(fresh, aad)).toBe("tok2");
  });
});

describe("worker runner lease+fencing, separate from API cron", () => {
  it("runs due jobs, skips lease-held, fences stale completion", async () => {
    let t = 1_000_000;
    const leases = new WorkerLeaseManager(() => t, 1000);
    let runs = 0;
    const runner = new WorkerRunner(
      [{ name: "job-a", intervalMs: 60_000, run: async () => { runs++; } }],
      { workerId: "w1", leases, now: () => t },
    );
    expect((await runner.tick(true)).ran).toEqual(["job-a"]);
    expect(runs).toBe(1);
    // Another worker holds the lease -> skip, never run anyway.
    leases.claim("job-a", "w2");
    const skipped = await runner.tick(true);
    expect(skipped.skippedLeaseHeld).toEqual(["job-a"]);
    expect(runs).toBe(1);
    // Lease expires, w1 reclaims with higher fencing; w2 cannot release.
    t += 2000;
    expect((await runner.tick(true)).ran).toEqual(["job-a"]);
    expect(leases.release("job-a", "w2", 1)).toBe(false);
  });
  it("job failure recorded, runner survives; interval respected", async () => {
    const t = 5_000_000;
    const runner = new WorkerRunner(
      [{ name: "boom", intervalMs: 60_000, run: async () => { throw new Error("db down (test)"); } }],
      { workerId: "w1", now: () => t },
    );
    const r = await runner.tick(true);
    expect(r.failed).toEqual([{ name: "boom", error: "db down (test)" }]);
    expect((await runner.tick()).ran).toEqual([]); // not due yet
    await runner.stop();
  });
  it("valkey status honest: unconfigured NOT_CONNECTED, malformed INVALID_CONFIG, configured withheld", () => {
    expect(workerQueueStatus({}).state).toBe("NOT_CONNECTED");
    expect(workerQueueStatus({ VALKEY_URL: "not a url" }).state).toBe("INVALID_CONFIG");
    const s = workerQueueStatus({ VALKEY_URL: "redis://user:secretpw@localhost:6379" });
    expect(s.state).toBe("CONFIGURED");
    expect(s.reason).not.toContain("secretpw");
    const report = workerStatusReport({});
    expect(report.queue.state).toBe("NOT_CONNECTED");
    expect(report.tokenEncryption.state).toBe("NOT_CONFIGURED");
    expect(report.deliveryProviders.every((p) => p.state === "NOT_CONNECTED")).toBe(true);
  });
});
