// R29-G artefact preview pipeline + DeliveryModule gate.
// Laws under test: local preview OFF by default (NOT_CONNECTED, blind
// approval blocked, no fake storage success); when explicitly enabled
// bytes are hash-bound to the exact version and re-verified on read;
// cross-tenant access is opaque; DeliveryModule imports only with a
// present+valid TOKEN_ENCRYPTION_KEY, else honest NOT_CONNECTED — and
// provider slots stay NOT_CONNECTED in both branches.
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Test } from "@nestjs/testing";
import {
  ArtefactPreviewService, artefactDecisionGate, artefactPreviewConfigFromEnv,
  ARTEFACT_PREVIEW_MAX_BYTES,
} from "../src/artefacts/artefact-preview";
import { ArtefactPreviewController } from "../src/artefacts/artefact-preview.controller";
import { deliveryGateStatus } from "../src/notifications/delivery-gate";
import { DeliveryGateModule, DELIVERY_GATE_STATUS } from "../src/notifications/delivery-gate.module";
import { DELIVERY_REGISTRY, TOKEN_ENCRYPTION } from "../src/notifications/delivery.module";
import { TokenEncryption } from "../src/security/token-encryption";
import type { CanonicalActor } from "../src/domain/authz";

const TENANT = "client-a";
const OTHER = "client-b";
const maker: CanonicalActor = {
  id: "maker-1", role: "TEAM", tenantId: null, accessibleTenantIds: [TENANT], assignedTenantIds: [TENANT],
};
const clientApprover: CanonicalActor = {
  id: "client-1", role: "CLIENT", tenantId: TENANT, accessibleTenantIds: [TENANT],
  contactType: "APPROVER",
};
const otherClient: CanonicalActor = {
  id: "client-2", role: "CLIENT", tenantId: OTHER, accessibleTenantIds: [OTHER],
  contactType: "APPROVER",
};
// Minimal PNG: signature + padding (magic check is signature-level).
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from("r29-g-fixture"),
]);
const pngSha = createHash("sha256").update(png).digest("hex");
const uploadInput = {
  tenantId: TENANT, fileId: "file-1", version: 3, fileName: "creative.png",
  contentType: "image/png", bytes: png,
};

describe("artefact preview: NOT_CONNECTED by default (fail-closed)", () => {
  it("env config: only explicit true enables; dir optional", () => {
    expect(artefactPreviewConfigFromEnv({}).enabled).toBe(false);
    expect(artefactPreviewConfigFromEnv({ ARTEFACT_LOCAL_PREVIEW_ENABLED: "yes" }).enabled).toBe(false);
    expect(artefactPreviewConfigFromEnv({ ARTEFACT_LOCAL_PREVIEW_ENABLED: "true" }))
      .toEqual({ enabled: true, dir: null });
    expect(artefactPreviewConfigFromEnv({
      ARTEFACT_LOCAL_PREVIEW_ENABLED: "TRUE", ARTEFACT_LOCAL_PREVIEW_DIR: " /tmp/x ",
    })).toEqual({ enabled: true, dir: "/tmp/x" });
  });

  it("disabled: status NOT_CONNECTED, upload refused 503, evidence blocks decision", async () => {
    const svc = ArtefactPreviewService.fromEnv({});
    const status = svc.status();
    expect(status.state).toBe("NOT_CONNECTED");
    expect(status.storage).toBeNull();
    expect(status.reason).toMatch(/NOT_CONNECTED/);
    await expect(svc.upload(maker, uploadInput))
      .rejects.toMatchObject({ code: "unavailable", reason: "NOT_CONNECTED", httpStatus: 503 });
    const ev = await svc.evidence(clientApprover, { tenantId: TENANT, version: 3, sha256: pngSha });
    expect(ev.state).toBe("NOT_CONNECTED");
    expect(ev.canDecide).toBe(false);
    expect(ev.blockedReason).toMatch(/blind|unseen|NOT_CONNECTED/i);
    expect(ev.evidence).toMatchObject({ kind: "none", previewUrl: null, version: "v3" });
    await expect(svc.content(clientApprover, "whatever"))
      .rejects.toMatchObject({ reason: "NOT_CONNECTED" });
  });
});

describe("artefact preview: local in-memory pipeline (labelled ephemeral)", () => {
  const svc = () => new ArtefactPreviewService({ enabled: true, dir: null });

  it("upload -> metadata -> evidence READY -> content bytes, all hash-bound", async () => {
    const s = svc();
    expect(s.status()).toMatchObject({
      state: "LOCAL_PREVIEW_READY",
      storage: { kind: "LOCAL_IN_MEMORY", label: "EPHEMERAL_LOCAL", durable: false },
    });
    const meta = await s.upload(maker, { ...uploadInput, expectedSha256: pngSha });
    expect(meta).toMatchObject({
      tenantId: TENANT, version: 3, kind: "image", sha256: pngSha,
      sizeBytes: png.length, state: "STORED_LOCAL_PREVIEW_READY",
      storage: { kind: "LOCAL_IN_MEMORY", label: "EPHEMERAL_LOCAL", durable: false },
    });
    const ev = await s.evidence(clientApprover, { tenantId: TENANT, version: 3, sha256: pngSha });
    expect(ev.state).toBe("PREVIEW_READY");
    expect(ev.canDecide).toBe(true);
    expect(ev.blockedReason).toBeNull();
    expect(ev.evidence).toMatchObject({
      kind: "image", version: "v3", previewVersion: "v3",
      sha256: pngSha, previewSha256: pngSha, storageLabel: "EPHEMERAL_LOCAL",
    });
    expect(ev.evidence.previewUrl).toBe(`/api/artefacts/previews/${meta.id}/content`);
    const content = await s.content(clientApprover, meta.id);
    expect(content.bytes.equals(png)).toBe(true);
    expect(content.metadata.id).toBe(meta.id);
  });

  it("blind approval stays blocked: wrong version, wrong/missing sha, no upload", async () => {
    const s = svc();
    await s.upload(maker, uploadInput);
    for (const input of [
      { tenantId: TENANT, version: 4, sha256: pngSha },
      { tenantId: TENANT, version: 3, sha256: "a".repeat(64) },
      { tenantId: TENANT, version: 3, sha256: null },
      { tenantId: TENANT, version: 3, sha256: "not-a-hash" },
    ]) {
      const ev = await s.evidence(clientApprover, input);
      expect(ev.canDecide).toBe(false);
      expect(ev.evidence.previewUrl).toBeNull();
      expect(ev.blockedReason).toBeTruthy();
    }
    const empty = await svc().evidence(clientApprover, { tenantId: TENANT, version: 3, sha256: pngSha });
    expect(empty.state).toBe("NOT_FOUND");
    expect(empty.canDecide).toBe(false);
  });

  it("upload negatives store nothing: sha mismatch, spoofed type, svg/html, oversize, empty, client uploader", async () => {
    const s = svc();
    await expect(s.upload(maker, { ...uploadInput, expectedSha256: "b".repeat(64) }))
      .rejects.toMatchObject({ code: "conflict", reason: "SHA_MISMATCH" });
    await expect(s.upload(maker, { ...uploadInput, bytes: Buffer.from("<html>evil</html>") }))
      .rejects.toMatchObject({ reason: "CONTENT_TYPE_MISMATCH" });
    await expect(s.upload(maker, {
      ...uploadInput, fileName: "x.svg", contentType: "image/svg+xml",
      bytes: Buffer.from("<svg onload=alert(1)>"),
    })).rejects.toMatchObject({ reason: "PREVIEW_UNSUPPORTED" });
    await expect(s.upload(maker, {
      ...uploadInput, fileName: "x.txt", contentType: "text/plain",
      bytes: Buffer.from("<script>alert(1)</script>"),
    })).rejects.toMatchObject({ reason: "CONTENT_TYPE_MISMATCH" });
    await expect(s.upload(maker, {
      ...uploadInput, bytes: Buffer.alloc(ARTEFACT_PREVIEW_MAX_BYTES + 1, 0x89),
    })).rejects.toMatchObject({ reason: "TOO_LARGE" });
    await expect(s.upload(maker, { ...uploadInput, bytes: Buffer.alloc(0) }))
      .rejects.toMatchObject({ reason: "BYTES" });
    await expect(s.upload(clientApprover, uploadInput))
      .rejects.toMatchObject({ code: "forbidden" });
    // Nothing from the refused uploads is previewable.
    const ev = await s.evidence(clientApprover, { tenantId: TENANT, version: 3, sha256: pngSha });
    expect(ev.state).toBe("NOT_FOUND");
    expect(ev.canDecide).toBe(false);
  });

  it("cross-tenant evidence/content/upload are opaque (no existence leak)", async () => {
    const s = svc();
    const meta = await s.upload(maker, uploadInput);
    const ev = await s.evidence(otherClient, { tenantId: TENANT, version: 3, sha256: pngSha });
    expect(ev.state).toBe("NOT_FOUND");
    expect(ev.metadata).toBeNull();
    expect(ev.canDecide).toBe(false);
    await expect(s.content(otherClient, meta.id))
      .rejects.toMatchObject({ code: "not_found", httpStatus: 404 });
    await expect(s.upload({ ...maker, accessibleTenantIds: [OTHER], assignedTenantIds: [OTHER] }, uploadInput))
      .rejects.toMatchObject({ code: "not_found" });
  });

  it("document (pdf) preview ready; gate pure-function negatives", async () => {
    const s = svc();
    const pdf = Buffer.from("%PDF-1.7\nr29-g");
    const pdfSha = createHash("sha256").update(pdf).digest("hex");
    const meta = await s.upload(maker, {
      tenantId: TENANT, version: 1, fileName: "deck.pdf",
      contentType: "application/pdf", bytes: pdf,
    });
    expect(meta.kind).toBe("document");
    expect((await s.evidence(clientApprover, { tenantId: TENANT, version: 1, sha256: pdfSha })).canDecide)
      .toBe(true);
    expect(artefactDecisionGate({
      state: "PREVIEW_READY", expectedVersion: 2, expectedSha256: pdfSha, metadata: meta,
    }).canDecide).toBe(false);
    expect(artefactDecisionGate({
      state: "INTEGRITY_FAILED", expectedVersion: 1, expectedSha256: pdfSha, metadata: null,
    }).blockedReason).toMatch(/no longer hash/);
    expect(artefactDecisionGate({
      state: "PREVIEW_READY", expectedVersion: 1, expectedSha256: null, metadata: meta,
    }).canDecide).toBe(false);
  });
});

describe("artefact preview: local filesystem store (labelled ephemeral)", () => {
  it("write verified on disk; tampered bytes -> INTEGRITY_FAILED, never served", async () => {
    const dir = await mkdtemp(join(tmpdir(), "r29g-artefact-"));
    try {
      const s = new ArtefactPreviewService({ enabled: true, dir });
      expect(s.status().storage).toMatchObject({ kind: "LOCAL_FILESYSTEM", durable: false });
      const meta = await s.upload(maker, uploadInput);
      const onDisk = await readFile(join(dir, `${meta.id}.bin`));
      expect(onDisk.equals(png)).toBe(true);
      expect((await s.evidence(clientApprover, { tenantId: TENANT, version: 3, sha256: pngSha })).canDecide)
        .toBe(true);
      await writeFile(join(dir, `${meta.id}.bin`), Buffer.from("tampered-bytes"));
      const ev = await s.evidence(clientApprover, { tenantId: TENANT, version: 3, sha256: pngSha });
      expect(ev.state).toBe("INTEGRITY_FAILED");
      expect(ev.canDecide).toBe(false);
      expect(ev.evidence.previewUrl).toBeNull();
      await expect(s.content(clientApprover, meta.id))
        .rejects.toMatchObject({ reason: "INTEGRITY_FAILED" });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("unwritable dir: upload fails honestly, no fake stored success", async () => {
    const dir = await mkdtemp(join(tmpdir(), "r29g-artefact-"));
    const fileAsDir = join(dir, "not-a-dir");
    await writeFile(fileAsDir, "x");
    try {
      const s = new ArtefactPreviewService({ enabled: true, dir: join(fileAsDir, "sub") });
      await expect(s.upload(maker, uploadInput))
        .rejects.toMatchObject({ code: "unavailable", reason: "LOCAL_STORAGE_FAILED" });
      const ev = await s.evidence(clientApprover, { tenantId: TENANT, version: 3, sha256: pngSha });
      expect(ev.canDecide).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("artefact preview controller: DTO + content headers", () => {
  it("base64 upload roundtrip via controller; bad base64/unknown field refused", async () => {
    const { tenantContextStorage } = await import("../src/tenancy/tenant-context");
    const svc = new ArtefactPreviewService({ enabled: true, dir: null });
    const controller = new ArtefactPreviewController(svc);
    const ctx = {
      userId: maker.id, keycloakId: "kc-1", role: "TEAM" as const,
      tenantId: null, accessibleTenantIds: [TENANT], assignedTenantIds: [TENANT],
    };
    const meta = await tenantContextStorage.run(ctx, () => controller.upload(TENANT, {
      version: 3, fileName: "creative.png", contentType: "image/png",
      contentBase64: png.toString("base64"), expectedSha256: pngSha,
    }));
    expect(meta.sha256).toBe(pngSha);
    await expect(tenantContextStorage.run(ctx, () => controller.upload(TENANT, {
      version: 3, fileName: "creative.png", contentType: "image/png",
      contentBase64: "!!!not-base64!!!",
    }))).rejects.toMatchObject({ status: 400 });
    await expect(tenantContextStorage.run(ctx, () => controller.upload(TENANT, {
      version: 3, fileName: "creative.png", contentType: "image/png",
      contentBase64: png.toString("base64"), surprise: true,
    }))).rejects.toMatchObject({ status: 400 });

    const headers: Record<string, string> = {};
    let sent: Buffer | null = null;
    const reply = {
      header(name: string, value: string) { headers[name] = value; return reply; },
      send(payload: Buffer) { sent = payload; return payload; },
    };
    await tenantContextStorage.run(ctx, () => controller.content(meta.id, reply));
    expect((sent as Buffer | null)?.equals(png)).toBe(true);
    expect(headers).toMatchObject({
      "content-type": "image/png",
      "x-content-type-options": "nosniff",
      "content-security-policy": "sandbox; default-src 'none'",
      "cache-control": "private, no-store",
    });
  });
});

describe("DeliveryModule gate: both branches", () => {
  const validKey = randomBytes(32).toString("base64");

  it("absent key: NOT_CONNECTED, module not imported, providers NOT_CONNECTED", () => {
    const status = deliveryGateStatus({});
    expect(status.moduleState).toBe("NOT_CONNECTED");
    expect(status.importModule).toBe(false);
    expect(status.tokenEncryption.state).toBe("NOT_CONFIGURED");
    expect(status.reason).toMatch(/NOT imported/);
    expect(status.providers.every((p) => !p.connected && p.state === "NOT_CONNECTED")).toBe(true);
    const dynamic = DeliveryGateModule.register({});
    expect(dynamic.imports).toEqual([]);
  });

  it("malformed key (incl. malformed previous): NOT_CONNECTED, key never echoed", () => {
    for (const env of [
      { TOKEN_ENCRYPTION_KEY: "short" },
      { TOKEN_ENCRYPTION_KEY: randomBytes(16).toString("base64") },
      { TOKEN_ENCRYPTION_KEY: validKey, TOKEN_ENCRYPTION_KEY_PREVIOUS: "bogus" },
    ]) {
      const status = deliveryGateStatus(env);
      expect(status.importModule).toBe(false);
      expect(status.moduleState).toBe("NOT_CONNECTED");
      expect(JSON.stringify(status)).not.toContain(validKey);
      expect(DeliveryGateModule.register(env).imports).toEqual([]);
    }
  });

  it("valid key: module imported, providers still NOT_CONNECTED (no fake sent)", () => {
    const status = deliveryGateStatus({ TOKEN_ENCRYPTION_KEY: validKey });
    expect(status.moduleState).toBe("IMPORTED");
    expect(status.importModule).toBe(true);
    expect(status.tokenEncryption.state).toBe("CONFIGURED");
    expect(status.reason).toMatch(/remain NOT_CONNECTED/);
    expect(JSON.stringify(status)).not.toContain(validKey);
    expect(status.providers.every((p) => !p.connected)).toBe(true);
    expect(DeliveryGateModule.register({ TOKEN_ENCRYPTION_KEY: validKey }).imports)
      .toHaveLength(1);
  });

  it("Nest graph: absent key compiles without DeliveryModule providers", async () => {
    const mod = await Test.createTestingModule({
      imports: [DeliveryGateModule.register({})],
    }).compile();
    expect(mod.get(DELIVERY_GATE_STATUS)).toMatchObject({ moduleState: "NOT_CONNECTED" });
    expect(() => mod.get(TOKEN_ENCRYPTION)).toThrow();
    expect(() => mod.get(DELIVERY_REGISTRY)).toThrow();
    await mod.close();
  });

  it("Nest graph: valid key compiles WITH working token encryption + registry", async () => {
    const mod = await Test.createTestingModule({
      imports: [DeliveryGateModule.register({ TOKEN_ENCRYPTION_KEY: validKey })],
    }).compile();
    expect(mod.get(DELIVERY_GATE_STATUS)).toMatchObject({ moduleState: "IMPORTED" });
    const enc = mod.get<TokenEncryption>(TOKEN_ENCRYPTION);
    const material = enc.encrypt("token-value", "ctx");
    expect(enc.decrypt(material, "ctx")).toBe("token-value");
    const registry = mod.get<{ statusList(): { connected: boolean }[] }>(DELIVERY_REGISTRY);
    expect(registry.statusList().every((p) => !p.connected)).toBe(true);
    await mod.close();
  });
});
