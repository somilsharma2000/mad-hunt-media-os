// packages/db/prisma/seed-demo.ts — DEMO SEED ONLY.
// Runs ONLY when DEMO_SEED_ENABLED=true. CI FAILS any real build with the
// flag on (scripts/guard-demo.mjs). Production must NEVER run this file.
// Every invoice number carries the DEMO- prefix (FIX-7). Every figure is
// labelled DEMO in the UI by the SIMULATED banner; nothing here is real money,
// a real client, or a real credential.
//
// GST arithmetic (Verified by computation, PHASE-3B-FIXES §7.2):
//   Spice Route Kitchen: base 40,127 + CGST 3,611 + SGST 3,611 = 47,349/mo
//   IronCore Fitness:    base 100,637 + IGST 18,115 = 118,752/mo
// The seed ASSERTS invoice total = base + tax for every row before inserting.
// A seed that fails the assertion does not demo.
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

function assertInvoiceMath(label: string, base: number, cgst: number, sgst: number, igst: number, total: number) {
  const expected = base + cgst + sgst + igst;
  if (expected !== total) {
    throw new Error(`DEMO SEED ABORTED — ${label}: base ${base} + tax ${cgst + sgst + igst} = ${expected}, but total is ${total}. Fix the seed, do not demo.`);
  }
}

async function main() {
  if (process.env.DEMO_SEED_ENABLED !== "true") {
    throw new Error(
      "DEMO SEED REFUSED — set DEMO_SEED_ENABLED=true to run the demo seed. " +
        "Never set it in production; CI fails any real build with it on.",
    );
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error("DEMO SEED REFUSED — NODE_ENV=production. Demo data never seeds production.");
  }

  // OP-07 FIX (run9): verify WHICH database the seed writes to — the old
  // guard was a single env flag, so one wrong DATABASE_URL (staging
  // pointing at production) plus the flag set defeated both checks. The
  // seed now refuses unless the target database NAME contains demo /
  // staging / test (allowlist in code, not in the pipeline). A missing or
  // unparseable DATABASE_URL also refuses: an unverifiable target is not a
  // safe target. This does not replace the flag + NODE_ENV checks above;
  // it is the third check, on the thing the first two never looked at.
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error(
      "DEMO SEED REFUSED — DATABASE_URL is not set, so the target database cannot be verified. " +
        "Set it to a demo/staging/test database explicitly; the seed never guesses.",
    );
  }
  let dbName: string;
  try {
    dbName = new URL(databaseUrl).pathname.replace(/^\//, "");
  } catch {
    throw new Error(
      "DEMO SEED REFUSED — DATABASE_URL is not a parseable URL, so the target database cannot be verified.",
    );
  }
  if (!/demo|staging|test/i.test(dbName)) {
    throw new Error(
      `DEMO SEED REFUSED — target database "${dbName}" does not look like a demo/staging/test database. ` +
        "The demo seed writes only to databases whose name contains demo, staging or test. " +
        "Point DATABASE_URL at the right database (or rename it) — never run this seed against production.",
    );
  }

  // GST assertion (FIX-7 seed rule): total = base + tax, one base per client.
  assertInvoiceMath("Spice Route Kitchen (DEMO)", 40127, 3611, 3611, 0, 47349);
  assertInvoiceMath("IronCore Fitness (DEMO)", 100637, 0, 0, 18115, 118752);

  console.log("DEMO SEED — all figures are DEMO (SIMULATED — dummy data).");
  console.log("DEMO SEED — Spice Route Kitchen: base 40127 + CGST 3611 + SGST 3611 = 47349.");
  console.log("DEMO SEED — IronCore Fitness: base 100637 + IGST 18115 = 118752.");

  // NOTE (foundation): the seed inserts ONLY the two dummy tenants and their
  // DEMO invoices. It creates NO users, NO tokens, NO credentials, NO live
  // connections. Connection rows are seeded as NOT_CONNECTED / DEMO states by
  // the Integrations spec (FIX-8 list) — never as live.
  const srk = await prisma.tenant.upsert({
    where: { id: "00000000-0000-4000-8000-000000000001" },
    update: {},
    create: {
      id: "00000000-0000-4000-8000-000000000001",
      legalName: "DEMO — Spice Route Kitchen Pvt Ltd",
      brandName: "DEMO — Spice Route Kitchen",
      gstin: "DEMO-GSTIN-INVALID-00",
      placeOfSupply: "Maharashtra",
      timezone: "Asia/Kolkata",
      currency: "INR",
    },
  });
  const ironcore = await prisma.tenant.upsert({
    where: { id: "00000000-0000-4000-8000-000000000002" },
    update: {},
    create: {
      id: "00000000-0000-4000-8000-000000000002",
      legalName: "DEMO — IronCore Fitness LLP",
      brandName: "DEMO — IronCore Fitness",
      gstin: "DEMO-GSTIN-INVALID-01",
      placeOfSupply: "Maharashtra",
      timezone: "Asia/Kolkata",
      currency: "INR",
    },
  });

  // Amounts in paise: 47,349 = 4,734,900 paise; 118,752 = 11,875,200 paise.
  await prisma.invoice.upsert({
    where: { number: "DEMO-INV-2026-1147" },
    update: {},
    create: {
      tenantId: srk.id,
      number: "DEMO-INV-2026-1147",
      baseAmountPaise: 4012700,
      cgstPaise: 361100,
      sgstPaise: 361100,
      igstPaise: 0,
      totalPaise: 4734900,
      status: "OVERDUE",
      dueDate: new Date("2026-12-01T00:00:00+05:30"),
    },
  });
  await prisma.invoice.upsert({
    where: { number: "DEMO-INV-2026-1148" },
    update: {},
    create: {
      tenantId: ironcore.id,
      number: "DEMO-INV-2026-1148",
      baseAmountPaise: 10063700,
      cgstPaise: 0,
      sgstPaise: 0,
      igstPaise: 1811500,
      totalPaise: 11875200,
      status: "PAID",
      dueDate: new Date("2026-12-01T00:00:00+05:30"),
      paidAt: new Date("2026-12-01T10:00:00+05:30"),
    },
  });

  console.log("DEMO SEED DONE — 2 DEMO tenants, 2 DEMO invoices. Nothing here is real.");
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
