// apps/api/src/integrations/adapters/s3.adapter.ts
// S3 file-storage adapter (TECH-STACK §7): AWS S3, ap-south-1 Mumbai.
// STATUS: DUMMY CONFIG ONLY. No credentials exist in this foundation, so the
// adapter REFUSES to run and logs DUMMY-NO-STORAGE. Files never pass through
// the app server — uploads/downloads use presigned URLs once connected.
// Per-client quotas + file-type/size limits are enforced at upload; lifecycle
// rules move objects to Infrequent Access after 90 days.
export type S3Status = "DUMMY-NO-STORAGE" | "READY";

export function s3Status(): S3Status {
  const hasCreds = Boolean(process.env.S3_ACCESS_KEY_ID && process.env.S3_SECRET_ACCESS_KEY);
  return hasCreds ? "READY" : "DUMMY-NO-STORAGE";
}

export function presignedUploadUrl(_key: string): never {
  if (s3Status() !== "READY") {
    throw new Error("DUMMY-NO-STORAGE — S3 is not connected. No credentials in the vault; no upload possible. This is the foundation state, not an error to work around.");
  }
  throw new Error("UNREACHABLE — S3 client is wired in the Phase 5 storage spike, not in the foundation.");
}

export function presignedDownloadUrl(_key: string): never {
  if (s3Status() !== "READY") {
    throw new Error("DUMMY-NO-STORAGE — S3 is not connected. No credentials in the vault; no download possible.");
  }
  throw new Error("UNREACHABLE — S3 client is wired in the Phase 5 storage spike, not in the foundation.");
}
