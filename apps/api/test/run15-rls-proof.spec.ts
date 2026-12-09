// Run 15 Worker C — gated wrapper around scripts/db/run15-rls-proof.mjs.
//
// SKIPPED by default: the harness boots a real (WASM) PostgreSQL, applies
// both migrations and runs negative RLS checks as the agency_app role.
// Enable explicitly:
//   RUN15_RLS_PROOF=1 npx jest --testPathPatterns=run15-rls-proof --runInBand
//
// As of Run 15 this FAILS when enabled: the harness found real policy
// leaks (see research_notes/agency-os/run15/03-DB-RLS.md). That red is
// the point — do not weaken the assertion to make it green; fix the
// policies (migration owner) until fail === 0.
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

const enabled = process.env.RUN15_RLS_PROOF === "1";
const describeIf = enabled ? describe : describe.skip;

describeIf("Run 15 RLS proof (real Postgres via PGlite, dummy data)", () => {
  it("migrations apply and every negative isolation check passes", () => {
    const script = resolve(__dirname, "../../../scripts/db/run15-rls-proof.mjs");
    let stdout: string;
    try {
      stdout = execFileSync("node", [script, "--json"], {
        encoding: "utf8",
        timeout: 180_000,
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
  }, 200_000);
});
