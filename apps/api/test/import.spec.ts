// R30-B import service tests. Fake repository only — no DB, no Prisma.
// Laws under test: dry-run writes nothing but audit; commit is
// all-or-nothing + hash-bound + idempotent (replay, not re-create);
// create-only (identical = skip, differing = conflict); tenant pinning
// (wrong-tenant row/project/invoice-number never lands or leaks);
// Admin zero-money on invoices; row-level errors collected per row.
import { HttpException } from "@nestjs/common";
import { parseCsv, parseImportPayload } from "../src/import/import-parse";
import { ImportService, type ImportActor } from "../src/import/import.service";
import { ImportController } from "../src/import/import.controller";
import {
  invoiceImportIdempotencyKey, invoiceImportNumber,
  type ExistingClient, type ExistingContact, type ExistingInvoice,
  type ExistingTask, type ImportRepository, type ImportTx,
} from "../src/import/import-repository";
import { tenantContextStorage } from "../src/tenancy/tenant-context";

const SA: ImportActor = { id: "sa-1", role: "SUPER_ADMIN" };
const ADMIN: ImportActor = { id: "admin-1", role: "ADMIN" };
const TEAM: ImportActor = { id: "team-1", role: "TEAM" };
const T1 = "tenant-1";
const T2 = "tenant-2";

interface AuditRec { action: string; eventId?: string; tenantId?: string | null; detail?: unknown }

class FakeImportRepo implements ImportRepository {
  tenants = new Map<string, ExistingClient & { status: string }>();
  contacts: ExistingContact[] = [];
  tasks: ExistingTask[] = [];
  invoices: ExistingInvoice[] = [];
  projects: { id: string; tenantId: string }[] = [];
  audits: AuditRec[] = [];
  calls: { method: string; tenantId?: string }[] = [];
  failNextCommitWithP2002 = false;
  private seq = 0;

  seedTenant(id: string): void {
    this.tenants.set(id, {
      id, legalName: `Legal ${id}`, brandName: `Brand ${id}`, gstin: null,
      placeOfSupply: null, timezone: "Asia/Kolkata", currency: "INR",
      status: "ACTIVE", relationshipKind: "CONFIRMED_CLIENT",
      evidenceKind: "NONE", evidenceNote: null,
    });
  }

  async run<T>(fn: (tx: ImportTx) => Promise<T>): Promise<T> {
    // Snapshot/rollback so all-or-nothing is actually exercised.
    const snap = structuredClone({
      tenants: [...this.tenants], contacts: this.contacts, tasks: this.tasks,
      invoices: this.invoices, audits: this.audits,
    });
    try {
      const out = await fn(this.tx());
      if (this.failNextCommitWithP2002) {
        this.failNextCommitWithP2002 = false;
        throw Object.assign(new Error("unique"), { code: "P2002" });
      }
      return out;
    } catch (e) {
      this.tenants = new Map(snap.tenants);
      this.contacts = snap.contacts; this.tasks = snap.tasks;
      this.invoices = snap.invoices; this.audits = snap.audits;
      throw e;
    }
  }

  private tx(): ImportTx {
    // Arrow functions capture `this` — no alias (lint no-this-alias).
    return {
      lockImport: async () => undefined,
      findTenant: async (tenantId) => {
        const t = this.tenants.get(tenantId);
        return t ? { id: t.id, status: t.status } : null;
      },
      findClients: async (gstins, brandNames) => [...this.tenants.values()].filter(
        (t) => (t.gstin && gstins.includes(t.gstin))
          || brandNames.some((b) => b.toLowerCase() === t.brandName.toLowerCase())),
      findContacts: async (tenantId, emails, names) => {
        this.calls.push({ method: "findContacts", tenantId });
        return this.contacts.filter((c) => c.tenantId === tenantId
          && ((c.email && emails.includes(c.email))
            || names.some((n) => n.toLowerCase() === c.name.toLowerCase())));
      },
      findPrimaryContact: async (tenantId) =>
        this.contacts.find((c) => c.tenantId === tenantId && c.isPrimary && c.isActive) ?? null,
      findProjects: async (tenantId, ids) => {
        this.calls.push({ method: "findProjects", tenantId });
        return this.projects.filter((p) => p.tenantId === tenantId && ids.includes(p.id));
      },
      findTasks: async (tenantId, projectIds, titles) => {
        this.calls.push({ method: "findTasks", tenantId });
        return this.tasks.filter((t) => t.tenantId === tenantId
          && projectIds.includes(t.projectId)
          && titles.some((x) => x.toLowerCase() === t.title.toLowerCase()));
      },
      findInvoicesByExternal: async (externals) => this.invoices.filter((i) =>
        externals.some((x) => i.idempotencyKey === invoiceImportIdempotencyKey(x)
          || i.number === invoiceImportNumber(x))),
      createClient: async (row) => {
        const id = `client-${++this.seq}`;
        this.tenants.set(id, { id, ...row });
        return { id };
      },
      createContact: async (tenantId, row) => {
        this.calls.push({ method: "createContact", tenantId });
        const id = `contact-${++this.seq}`;
        this.contacts.push({ id, tenantId, ...row });
        return { id };
      },
      createTask: async (tenantId, row) => {
        this.calls.push({ method: "createTask", tenantId });
        const id = `task-${++this.seq}`;
        this.tasks.push({ id, tenantId, ...row });
        return { id };
      },
      createInvoice: async (tenantId, row) => {
        this.calls.push({ method: "createInvoice", tenantId });
        const id = `invoice-${++this.seq}`;
        this.invoices.push({
          id, tenantId, number: invoiceImportNumber(row.externalNumber),
          idempotencyKey: invoiceImportIdempotencyKey(row.externalNumber),
          baseAmountPaise: row.baseAmountPaise, cgstPaise: row.cgstPaise,
          sgstPaise: row.sgstPaise, igstPaise: row.igstPaise,
          totalPaise: row.totalPaise, status: row.status, currency: row.currency,
          dueDate: row.dueDate, issuedAt: row.issuedAt,
          sacCode: row.sacCode, placeOfSupply: row.placeOfSupply,
        });
        return { id };
      },
      findBatchAudit: async (eventId) => {
        const a = this.audits.find((x) => x.eventId === eventId);
        return a ? { eventId, detail: a.detail } : null;
      },
      appendAudit: async (action, opts) => {
        this.audits.push({ action, eventId: opts.eventId, tenantId: opts.tenantId, detail: opts.detail });
      },
    };
  }
}

const setup = () => {
  const repo = new FakeImportRepo();
  repo.seedTenant(T1); repo.seedTenant(T2);
  repo.projects.push({ id: "proj-1", tenantId: T1 }, { id: "proj-2", tenantId: T2 });
  return { repo, svc: new ImportService(repo) };
};
const json = (rows: unknown[]) => ({ format: "json", rows });
const commitBody = (rows: unknown[], hash: string, key = "batch-key-1") =>
  ({ ...json(rows), idempotencyKey: key, expectedContentHash: hash });

describe("import parsing", () => {
  it("CSV: BOM, quoted commas/quotes/newlines, CRLF", () => {
    const csv = "\uFEFFname,email\r\n\"Doe, Jane\",\"jane@example.com\"\r\n\"Multi\nLine\",m@example.com\r\n";
    const { headers, rows } = parseCsv(csv);
    expect(headers).toEqual(["name", "email"]);
    expect(rows[0]).toEqual({ name: "Doe, Jane", email: "jane@example.com" });
    expect(rows[1].name).toBe("Multi\nLine");
  });
  it("CSV: unterminated quote and extra cells fail whole file", () => {
    expect(() => parseCsv('name\n"oops')).toThrow(/unterminated/);
    expect(() => parseCsv("name,email\na,b,c")).toThrow(/cells/);
  });
  it("headers: unknown, duplicate, missing-required all rejected", () => {
    expect(() => parseImportPayload("contacts", { format: "csv", content: "name,shoeSize\nA,9" }))
      .toThrow(/Unknown column/);
    expect(() => parseImportPayload("contacts", { format: "csv", content: "name,name\nA,B" }))
      .toThrow(/Duplicate/);
    expect(() => parseImportPayload("clients", { format: "csv", content: "brandName\nB" }))
      .toThrow(/Missing required/);
    // Caller-supplied ids are unknown columns by design.
    expect(() => parseImportPayload("contacts", json([{ id: "x", name: "A", email: "a@b.co" }])))
      .toThrow(/Unknown column "id"/);
  });
  it("caps: >1000 rows and empty payload rejected", () => {
    const rows = Array.from({ length: 1001 }, (_, i) => ({ name: `N${i}`, email: `n${i}@e.co` }));
    expect(() => parseImportPayload("contacts", json(rows))).toThrow(/1000 rows/);
    expect(() => parseImportPayload("contacts", json([]))).toThrow(/no data rows/);
    expect(() => parseImportPayload("contacts", { format: "xml", content: "x" }))
      .toThrow(/format must be/);
  });
});

describe("import authz + tenant scope", () => {
  it("invoices are SA-only even for dry-run; Team cannot import at all", async () => {
    const { svc } = setup();
    const inv = json([{ externalNumber: "E1", baseAmountPaise: 100, totalPaise: 100, dueDate: "2027-01-31" }]);
    await expect(svc.dryRun(ADMIN, "invoices", T1, inv)).rejects.toMatchObject({ httpStatus: 403 });
    await expect(svc.dryRun(TEAM, "clients", null, json([{ legalName: "L", brandName: "B" }])))
      .rejects.toMatchObject({ httpStatus: 403 });
    await expect(svc.dryRun({ ...SA, isPreview: true }, "clients", null,
      json([{ legalName: "L", brandName: "B" }]))).rejects.toMatchObject({ httpStatus: 403 });
  });
  it("unknown target tenant is opaque 404; clients take no tenant", async () => {
    const { svc } = setup();
    await expect(svc.dryRun(SA, "contacts", "nope", json([{ name: "A", email: "a@b.co" }])))
      .rejects.toMatchObject({ httpStatus: 404 });
    await expect(svc.dryRun(SA, "clients", T1, json([{ legalName: "L", brandName: "B" }])))
      .rejects.toMatchObject({ httpStatus: 400 });
  });
  it("row naming another tenant is rejected, never retargeted", async () => {
    const { repo, svc } = setup();
    const report = await svc.dryRun(SA, "contacts", T1,
      json([{ name: "A", email: "a@b.co", tenantId: T2 }]));
    expect(report.rows[0].action).toBe("error");
    expect(report.rows[0].errors[0].code).toBe("TENANT_MISMATCH");
    expect(repo.contacts).toHaveLength(0);
  });
});

describe("clients import", () => {
  const rows = [
    { legalName: "Acme Legal Pvt Ltd", brandName: "Acme", gstin: "08ABCDE1234F1Z5" },
    { legalName: "Beta Legal", brandName: "Beta", status: "ONBOARDING" },
  ];
  it("dry-run creates nothing, audits; commit creates + audits batch", async () => {
    const { repo, svc } = setup();
    const dry = await svc.dryRun(SA, "clients", null, json(rows));
    expect(dry.counts).toEqual({ total: 2, create: 2, skip: 0, conflict: 0, error: 0 });
    expect(repo.tenants.size).toBe(2); // only seeds
    expect(repo.audits.map((a) => a.action)).toEqual(["IMPORT_DRY_RUN"]);
    const done = await svc.commit(SA, "clients", null, commitBody(rows, dry.contentHash));
    expect(done.committed).toBe(true);
    expect(done.rows.every((r) => r.createdId)).toBe(true);
    expect(repo.tenants.size).toBe(4);
    expect(repo.audits.at(-1)?.action).toBe("IMPORT_COMMITTED");
    expect(repo.audits.at(-1)?.eventId).toMatch(/^import:batch:/);
  });
  it("replay same key+hash returns original, creates nothing twice", async () => {
    const { repo, svc } = setup();
    const dry = await svc.dryRun(SA, "clients", null, json(rows));
    await svc.commit(SA, "clients", null, commitBody(rows, dry.contentHash));
    const replay = await svc.commit(SA, "clients", null, commitBody(rows, dry.contentHash));
    expect(replay.replayed).toBe(true);
    expect(repo.tenants.size).toBe(4);
    // Same key, different file = conflict, not a second import.
    const other = [{ legalName: "Other", brandName: "Other" }];
    const dry2 = await svc.dryRun(SA, "clients", null, json(other));
    await expect(svc.commit(SA, "clients", null, commitBody(other, dry2.contentHash)))
      .rejects.toMatchObject({ httpStatus: 409 });
  });
  it("re-import with new key: identical skips, differing conflicts, ACTIVE rejected", async () => {
    const { svc } = setup();
    const dry = await svc.dryRun(SA, "clients", null, json(rows));
    await svc.commit(SA, "clients", null, commitBody(rows, dry.contentHash));
    const again = await svc.dryRun(SA, "clients", null, json(rows));
    expect(again.counts.skip).toBe(2);
    const changed = [{ ...rows[0], currency: "USD" }];
    const conflicted = await svc.dryRun(SA, "clients", null, json(changed));
    expect(conflicted.rows[0].action).toBe("conflict");
    expect(conflicted.rows[0].errors[0].code).toBe("EXISTING_DIFFERS");
    const active = await svc.dryRun(SA, "clients", null,
      json([{ legalName: "L", brandName: "B", status: "ACTIVE" }]));
    expect(active.rows[0].errors[0].code).toBe("ONBOARDING_GATE");
    const badGstin = await svc.dryRun(SA, "clients", null,
      json([{ legalName: "L", brandName: "B", gstin: "123" }]));
    expect(badGstin.rows[0].errors[0].code).toBe("GSTIN");
  });
  it("commit blocked by one bad row writes NOTHING (all-or-nothing)", async () => {
    const { repo, svc } = setup();
    const mixed = [rows[0], { legalName: "", brandName: "Broken" }];
    const dry = await svc.dryRun(SA, "clients", null, json(mixed));
    expect(dry.counts.error).toBe(1);
    const done = await svc.commit(SA, "clients", null, commitBody(mixed, dry.contentHash));
    expect(done.committed).toBe(false);
    expect(repo.tenants.size).toBe(2);
    expect(repo.audits.at(-1)?.action).toBe("IMPORT_COMMIT_REJECTED");
  });
  it("commit without matching dry-run hash is 409", async () => {
    const { svc } = setup();
    await expect(svc.commit(SA, "clients", null, commitBody(rows, "deadbeef")))
      .rejects.toMatchObject({ httpStatus: 409 });
    await expect(svc.commit(SA, "clients", null,
      { ...json(rows), expectedContentHash: "x" })).rejects.toMatchObject({ httpStatus: 400 });
  });
  it("in-file duplicates: identical skips, differing conflicts", async () => {
    const { svc } = setup();
    const dry = await svc.dryRun(SA, "clients", null, json([rows[0], rows[0]]));
    expect(dry.rows[1].action).toBe("skip");
    const dry2 = await svc.dryRun(SA, "clients", null,
      json([rows[0], { ...rows[0], currency: "USD" }]));
    expect(dry2.rows[1].action).toBe("conflict");
  });
});

describe("contacts + tasks import", () => {
  it("CSV contacts commit pinned to target tenant; primary rules", async () => {
    const { repo, svc } = setup();
    const csv = "name,email,contactType,isPrimary\nOwner One,owner@acme.co,OWNER,true\nStaff One,staff@acme.co,STAFF,false\n";
    const dry = await svc.dryRun(ADMIN, "contacts", T1, { format: "csv", content: csv });
    expect(dry.counts.create).toBe(2);
    const done = await svc.commit(ADMIN, "contacts", T1,
      { format: "csv", content: csv, idempotencyKey: "contacts-batch-1", expectedContentHash: dry.contentHash });
    expect(done.committed).toBe(true);
    expect(repo.contacts.every((c) => c.tenantId === T1)).toBe(true);
    expect(repo.calls.filter((c) => c.method === "createContact")
      .every((c) => c.tenantId === T1)).toBe(true);
    // Second primary for same tenant conflicts; other tenant unaffected.
    const dry2 = await svc.dryRun(SA, "contacts", T1,
      json([{ name: "New Owner", email: "new@acme.co", isPrimary: true }]));
    expect(dry2.rows[0].errors[0].code).toBe("PRIMARY_EXISTS");
    const dry3 = await svc.dryRun(SA, "contacts", T2,
      json([{ name: "Owner One", email: "owner@acme.co", isPrimary: true }]));
    expect(dry3.rows[0].action).toBe("create"); // same email, different tenant = fine
  });
  it("contact without email/phone and bad email are row errors", async () => {
    const { svc } = setup();
    const dry = await svc.dryRun(SA, "contacts", T1, json([
      { name: "No Key" }, { name: "Bad", email: "not-an-email" },
    ]));
    expect(dry.rows[0].errors.map((e) => e.code)).toContain("CONTACT_KEY");
    expect(dry.rows[1].errors.map((e) => e.code)).toContain("EMAIL");
  });
  it("task project must belong to target tenant (opaque row error)", async () => {
    const { repo, svc } = setup();
    const dry = await svc.dryRun(SA, "tasks", T1, json([
      { projectId: "proj-2", title: "Foreign", briefInternal: "x" },
      { projectId: "proj-1", title: "Own", briefInternal: "y", dueDate: "2027-02-30" },
      { projectId: "proj-1", title: "Good", briefInternal: "z", status: "BLOCKED" },
    ]));
    expect(dry.rows[0].errors[0].code).toBe("PROJECT_NOT_IN_TENANT");
    expect(dry.rows[1].errors[0].code).toBe("DATE");
    expect(dry.rows[2].errors[0].code).toBe("REQUIRED"); // blockedReason
    const good = [{ projectId: "proj-1", title: "Good", briefInternal: "z" }];
    const dry2 = await svc.dryRun(SA, "tasks", T1, json(good));
    await svc.commit(SA, "tasks", T1, commitBody(good, dry2.contentHash, "tasks-batch-1"));
    expect(repo.tasks[0].tenantId).toBe(T1);
    const again = await svc.dryRun(SA, "tasks", T1, json(good));
    expect(again.rows[0].action).toBe("skip");
  });
});

describe("invoices import", () => {
  const inv = {
    externalNumber: "INV-2026-001", baseAmountPaise: 100000, cgstPaise: 9000,
    sgstPaise: 9000, totalPaise: 118000, dueDate: "2027-01-31", status: "UNPAID",
  };
  it("commit + reconciliation totals; number namespaced, sequence untouched", async () => {
    const { repo, svc } = setup();
    const dry = await svc.dryRun(SA, "invoices", T1, json([inv]));
    expect(dry.reconciliation.invoiceTotalsPaise).toEqual({ base: 100000, tax: 18000, total: 118000 });
    expect(dry.reconciliation.invoicesByStatus).toEqual({ UNPAID: { count: 1, totalPaise: 118000 } });
    await svc.commit(SA, "invoices", T1, commitBody([inv], dry.contentHash, "inv-batch-1"));
    expect(repo.invoices[0].number).toBe("IMPORT-INV-2026-001");
    expect(repo.invoices[0].tenantId).toBe(T1);
    const again = await svc.dryRun(SA, "invoices", T1, json([inv]));
    expect(again.rows[0].action).toBe("skip");
  });
  it("same externalNumber under another tenant: opaque conflict, no leak", async () => {
    const { svc } = setup();
    const dry = await svc.dryRun(SA, "invoices", T1, json([inv]));
    await svc.commit(SA, "invoices", T1, commitBody([inv], dry.contentHash, "inv-batch-1"));
    const foreign = await svc.dryRun(SA, "invoices", T2, json([inv]));
    expect(foreign.rows[0].action).toBe("conflict");
    expect(foreign.rows[0].errors[0].code).toBe("DUPLICATE_EXTERNAL_NUMBER");
    expect(JSON.stringify(foreign)).not.toContain(T1);
  });
  it("money validation: total mismatch, GST split, PAID, decimal paise", async () => {
    const { svc } = setup();
    const dry = await svc.dryRun(SA, "invoices", T1, json([
      { ...inv, externalNumber: "A1", totalPaise: 1 },
      { ...inv, externalNumber: "A2", igstPaise: 18000, totalPaise: 136000 },
      { ...inv, externalNumber: "A3", status: "PAID" },
      { ...inv, externalNumber: "A4", baseAmountPaise: 1000.5 },
    ]));
    const codes = dry.rows.map((r) => r.errors.map((e) => e.code));
    expect(codes[0]).toContain("TOTAL_MISMATCH");
    expect(codes[1]).toContain("GST_SPLIT");
    expect(codes[2]).toContain("MONEY_TRUTH");
    expect(codes[3]).toContain("PAISE");
    expect(dry.counts.error).toBe(4);
  });
  it("P2002 race with no prior batch -> 409 IMPORT_RACE, nothing partial", async () => {
    const { repo, svc } = setup();
    const dry = await svc.dryRun(SA, "invoices", T1, json([inv]));
    repo.failNextCommitWithP2002 = true;
    await expect(svc.commit(SA, "invoices", T1, commitBody([inv], dry.contentHash, "inv-race-1")))
      .rejects.toMatchObject({ httpStatus: 409 });
    expect(repo.invoices).toHaveLength(0);
  });
});

describe("import controller", () => {
  const ctx = {
    userId: "sa-1", keycloakId: "kc-1", role: "SUPER_ADMIN" as const,
    tenantId: null, accessibleTenantIds: null,
  };
  it("template route + blocked commit returns 409 with report", async () => {
    const { svc } = setup();
    const ctl = new ImportController(svc);
    await tenantContextStorage.run(ctx, async () => {
      const tpl = await ctl.template("invoices");
      expect(tpl.requiredColumns).toContain("externalNumber");
      const rows = [{ name: "No Key" }];
      const dry = await ctl.tenantDryRun(T1, "contacts", json(rows));
      try {
        await ctl.tenantCommit(T1, "contacts", commitBody(rows, dry.contentHash, "ctl-batch-1"));
      } catch (e) {
        expect((e as HttpException).getStatus()).toBe(409);
        expect((e as HttpException).getResponse()).toMatchObject({ committed: false });
      }
      let entityStatus = 0;
      try { ctl.tenantDryRun(T1, "clients", json([])); }
      catch (e) { entityStatus = (e as HttpException).getStatus(); }
      expect(entityStatus).toBe(400);
    });
  });
});
