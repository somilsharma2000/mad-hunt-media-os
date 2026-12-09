// Run 16 Worker B — gated wrapper around scripts/db/run16-rls-proof.mjs.
//
// SKIPPED by default: the harness boots a real (WASM) PostgreSQL 17.5,
// applies all 6 migrations (54 canonical tables, 202 policies) and runs
// 177 checks (incl. AUTH-* actor-self auth-handoff negatives) as the
// agency_app role. Enable explicitly:
//   RUN16_RLS_PROOF=1 npx jest --testPathPatterns=run16-rls-proof --runInBand
//
// Green on PGlite is necessary, not sufficient: docker postgres:18.6 +
// pooling + Nest/Prisma-client path remain unproven (see
// research_notes/agency-os/run16/02-DB-RLS.md).
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

const enabled = process.env.RUN16_RLS_PROOF === "1";
const describeIf = enabled ? describe : describe.skip;

describeIf("Run 16 RLS proof (54 tables, 177 checks, real Postgres via PGlite, dummy data)", () => {
  it("migrations apply and every negative isolation check passes", () => {
    const script = resolve(__dirname, "../../../scripts/db/run16-rls-proof.mjs");
    let stdout: string;
    try {
      stdout = execFileSync("node", [script, "--json"], {
        encoding: "utf8",
        timeout: 240_000,
      });
    } catch (e) {
      stdout = String((e as { stdout?: unknown }).stdout ?? "");
      if (!stdout) throw e;
    }
    const report = JSON.parse(stdout) as {
      results: { pass: boolean }[]; fail: number; pass: number; total: number;
    };
    const failures = report.results.filter((r) => !r.pass);
    expect(failures).toEqual([]);
    expect(report.fail).toBe(0);
    expect(report.pass).toBe(report.total);
  }, 260_000);
});
