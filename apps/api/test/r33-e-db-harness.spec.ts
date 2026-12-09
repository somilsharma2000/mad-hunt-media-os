// R33-E — static guard for the gated DB harness triage.
// The gated suite (run18-db-runtime, RUN18_DB_RUNTIME=1, PGlite) is
// skipped in the normal run, so its stale-payload regression (R32-C:
// HTTP invoice create 400) was invisible to CI. These pins keep the
// harness aligned with the R27 HTTP contract without a DB:
//  - no caller `interState` in the HTTP invoice payload (DTO rejects
//    unknown fields; DbInvoiceService derives GST from TaxProfiles)
//  - agency + tenant-B TaxProfile seed present (agency profile is
//    required, else invoice create is setup-pending by design)
//  - concurrency probes stay labelled LIMIT (single-backend PGlite
//    socket; a pass there is not multi-backend concurrency proof)
import { readFileSync } from "node:fs";
import { join } from "node:path";

const spec = readFileSync(join(__dirname, "run18-db-runtime.spec.ts"), "utf8");

describe("r33-e gated DB harness pins", () => {
  it("HTTP invoice payload carries no retired caller interState", () => {
    const httpInvoice = spec.slice(spec.indexOf("SA creates invoice for tenant B over HTTP"));
    const send = httpInvoice.slice(httpInvoice.indexOf(".send("), httpInvoice.indexOf(".expect(201)"));
    expect(send).not.toContain("interState");
    expect(send).toContain("basePaise: 200000");
  });

  it("seed includes agency + tenant-B TaxProfiles with owner shape", () => {
    expect(spec).toContain(`'AGENCY','e0000000-0000-4000-8000-000000000001',NULL`);
    expect(spec).toContain(`'CLIENT',NULL,'\${B}'`);
    expect(spec).toContain(`INSERT INTO "Agency"`);
  });

  it("concurrency probes remain LIMIT-labelled, evidence recorded", () => {
    expect(spec).toContain("concurrency probes (LAST: parallel txs may kill the single-backend socket)");
    expect(spec).toContain("evidence.parallelScopedTx");
    expect(spec).toContain("evidence.txConnectionRetries");
  });
});
