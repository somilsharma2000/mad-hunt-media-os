// R29-G artefact preview HTTP surface. Actor identity ONLY from the
// guard-installed tenant context; preview mutations refused (read-only
// preview-as-member). Content is served inline with nosniff + CSP
// sandbox + no-store: artefact bytes are untrusted maker input and must
// never execute in the agency origin.
import {
  Body, Controller, Get, HttpException, Param, Post, Query, Res,
} from "@nestjs/common";
import { Roles } from "../auth/roles.decorator";
import { assertNotPreviewMutation, getTenantContext } from "../tenancy/tenant-context";
import type { CanonicalActor } from "../domain/authz";
import { validateDto } from "../domain/dto-validation";
import { DomainError, validation } from "../domain/errors";
import { ArtefactPreviewService } from "./artefact-preview";

interface PreviewReply {
  header(name: string, value: string): PreviewReply;
  send(payload: Buffer): unknown;
}

@Roles("SUPER_ADMIN", "ADMIN", "ACCOUNT_MANAGER", "TEAM", "CLIENT")
@Controller("artefacts")
export class ArtefactPreviewController {
  constructor(private readonly previews: ArtefactPreviewService) {}

  private actor(): CanonicalActor {
    const ctx = getTenantContext();
    return {
      id: ctx.userId, role: ctx.role, tenantId: ctx.tenantId,
      accessibleTenantIds: ctx.accessibleTenantIds,
      assignedTenantIds: ctx.assignedTenantIds, // R40-A E2 file:read
      contactType: ctx.contactType ?? null, isActive: ctx.isActive,
    };
  }
  private async run<T>(fn: () => Promise<T> | T): Promise<T> {
    try { return await fn(); } catch (e) {
      if (e instanceof DomainError) throw new HttpException(e.toJSON(), e.httpStatus);
      throw e;
    }
  }

  /** Honest pipeline state: NOT_CONNECTED unless local preview was
   *  explicitly enabled; EPHEMERAL_LOCAL labelling when it was. */
  @Get("preview/status")
  status() { return this.previews.status(); }

  /** Upload exact-version bytes (base64 JSON; global 1 MiB body limit
   *  is why the service caps raw bytes at 700_000). Success is only
   *  returned after the local store verifies the write + hash. */
  @Post("tenants/:tenantId/previews")
  upload(@Param("tenantId") tenantId: string, @Body() body: unknown) {
    return this.run(() => {
      assertNotPreviewMutation();
      const dto = validateDto<{
        fileId?: string; version: number; fileName: string;
        contentType: string; contentBase64: string; expectedSha256?: string;
      }>(body, {
        fileId: { kind: "string", max: 200 },
        version: { kind: "number", required: true, integer: true, min: 1 },
        fileName: { kind: "string", required: true, max: 255 },
        contentType: { kind: "string", required: true, max: 100 },
        // 700_000 raw bytes -> ~933_336 base64 chars; cap above that so
        // the service's byte cap (not a DTO string cap) names the limit.
        contentBase64: { kind: "string", required: true, max: 1_000_000 },
        expectedSha256: { kind: "string", max: 128 },
      });
      const b64 = dto.contentBase64.trim();
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64) || b64.length % 4 !== 0)
        throw validation("contentBase64 must be valid base64", "BASE64");
      const bytes = Buffer.from(b64, "base64");
      if (bytes.toString("base64") !== b64)
        throw validation("contentBase64 must be canonical base64", "BASE64");
      return this.previews.upload(this.actor(), {
        tenantId, fileId: dto.fileId, version: dto.version,
        fileName: dto.fileName, contentType: dto.contentType, bytes,
        expectedSha256: dto.expectedSha256,
      });
    });
  }

  /** Approval evidence for one exact version: READY only when local
   *  bytes exist and re-hash to the submitted sha256; otherwise the
   *  blocked state + reason the decision gate renders. */
  @Get("tenants/:tenantId/previews/evidence")
  evidence(
    @Param("tenantId") tenantId: string,
    @Query("version") version?: string,
    @Query("sha256") sha256?: string,
  ) {
    return this.run(() => {
      const v = Number(version);
      if (!version || !Number.isSafeInteger(v) || v < 1)
        throw validation("version query param must be a positive integer", "VERSION");
      return this.previews.evidence(this.actor(), { tenantId, version: v, sha256 });
    });
  }

  @Get("previews/:id/content")
  async content(@Param("id") id: string, @Res() reply: PreviewReply): Promise<unknown> {
    const { metadata, bytes } = await this.run(() => this.previews.content(this.actor(), id));
    return reply
      .header("content-type", metadata.contentType)
      .header("content-length", String(bytes.length))
      .header("x-content-type-options", "nosniff")
      .header("content-security-policy", "sandbox; default-src 'none'")
      .header("cache-control", "private, no-store")
      .header("content-disposition", `inline; filename="artefact-v${metadata.version}"`)
      .send(bytes);
  }
}
