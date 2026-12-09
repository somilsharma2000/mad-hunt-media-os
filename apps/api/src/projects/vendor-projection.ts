// apps/api/src/projects/vendor-projection.ts
// Vendor-safe projection (F-172 / FIX-1). The Vendor role receives a
// server-side projection built ONLY from the allowlisted fields below.
// Client name, PII, pricing, invoices, internal comments are ABSENT from the
// response schema — they are not filtered in the UI, they never leave the API.
// Two-brief rule: Vendor renders ONLY briefVendor. briefInternal is never
// included in a vendor response, in any field, under any flag.
export interface VendorTaskView {
  taskId: string;
  title: string;
  briefVendor: string;
  dueDate: string | null;
  status: string;
  // Files EXPLICITLY shared to that task only (per-file opt-in, default NOT
  // shared). File names are rewritten to a task-scoped name before Vendor
  // sees them; metadata is stripped on share.
  files: { fileId: string; taskScopedName: string }[];
  // Approval outcome as "Approved" / "Changes requested" ONLY — no verbatim
  // client comment, ever (F-172). The usable instruction is the separate
  // vendor-safe revision note, written by Admin.
  approvalOutcome: "Approved" | "Changes requested" | "Pending" | null;
  revisionNote: string | null;
  // Watermark for attribution (vendor identity + timestamp) on vendor pages.
  watermark: string;
}

/** R44-F (R44-C H2): extension allowlist. The old
 *  displayName.split(".").pop() leaked the whole filename for a
 *  dotless name (and any suffix for dotted ones). Only a known-safe
 *  extension survives; anything else becomes "file". */
const VENDOR_SAFE_EXTENSIONS = new Set([
  "mp4", "mov", "webm", "mp3", "wav", "png", "jpg", "jpeg", "webp",
  "gif", "svg", "pdf", "txt", "md", "csv", "zip", "psd", "ai", "fig",
]);

export function vendorSafeExtension(displayName: string): string {
  const dot = displayName.lastIndexOf(".");
  if (dot <= 0 || dot === displayName.length - 1) return "file";
  const ext = displayName.slice(dot + 1).toLowerCase();
  return VENDOR_SAFE_EXTENSIONS.has(ext) ? ext : "file";
}

export function toVendorTaskView(task: {
  id: string;
  title: string;
  briefVendor: string | null;
  dueDate: Date | null;
  status: string;
  files: { id: string; displayName: string; sharedWithVendor: boolean; vendorContentChecked: boolean }[];
  approvals: { status: string }[];
  vendorRevisionNote?: string | null;
}, vendorIdentity: string): VendorTaskView {
  if (!task.briefVendor) {
    // A task cannot be assigned to a vendor with an empty vendor-safe brief.
    throw new Error("DENIED — vendor task has no vendor-safe brief. Assign it in the OS first.");
  }
  return {
    taskId: task.id,
    title: task.title,
    briefVendor: task.briefVendor,
    dueDate: task.dueDate?.toISOString() ?? null,
    status: task.status,
    files: task.files
      .filter((f) => f.sharedWithVendor && f.vendorContentChecked)
      .map((f) => ({ fileId: f.id, taskScopedName: `${task.id}.${vendorSafeExtension(f.displayName)}` })),
    approvalOutcome:
      task.approvals[0]?.status === "APPROVED"
        ? "Approved"
        : task.approvals[0]?.status === "CHANGES_REQUESTED"
          ? "Changes requested"
          : task.approvals[0]
            ? "Pending"
            : null,
    revisionNote: task.vendorRevisionNote ?? null,
    watermark: `${vendorIdentity} — ${new Date().toISOString()}`,
  };
}
