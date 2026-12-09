// apps/api/src/vault/esign.stub.ts
// E-sign — STUB ONLY (founder elaboration: docs vault, e-sign stub).
// No e-sign provider is called, no signature is real, no document is
// marked "signed" by this code. A signature request throws
// ESIGN_NOT_CONFIGURED until Super Admin connects a provider (DocuSign /
// Adobe Sign / Leegality — provider choice is a Phase 6 decision, not
// taken here) with vault credentials.
//
// What IS real: the rule that a document's "signed" state can only come
// from a provider callback, never from a UI toggle. The vault service
// enforces it — there is no `markSigned` method anywhere in the codebase
// on purpose. If one is ever added, it must verify a provider callback
// first, and the Guardian review must approve it in writing.
export interface EsignRequest {
  documentId: string;
  version: number;
  signerUserId: string;
  signerEmail: string;
}

export function requestSignature(_req: EsignRequest): never {
  throw new Error(
    "ESIGN_NOT_CONFIGURED — no e-sign provider is connected. No signature request has been sent and no document is marked signed. " +
      "Connect an e-sign provider in the Super Admin-only Integrations section first (Phase 6 decision: provider not chosen).",
  );
}

/** A signature is valid ONLY if it came from a provider callback carrying
 *  the provider's signature id + the document version it was signed at.
 *  A "signed" flag without both is rejected — this is the rule the real
 *  callback handler will enforce. */
export function isValidSignatureRecord(rec: { providerSignatureId?: string | null; signedVersion?: number | null; documentVersion: number }): boolean {
  if (!rec.providerSignatureId) return false;
  if (rec.signedVersion === null || rec.signedVersion === undefined) return false;
  return rec.signedVersion === rec.documentVersion;
}
