// apps/api/src/crm/crm.service.ts
// CRM / Leads (module 1). Lead -> pipeline -> proposal -> signed -> client.
// Niche is a field on the client record (D-02). Changing a client's niche
// needs Super Admin approval + a logged reason (PIPELINES-WORKFLOWS §3.1) —
// it changes the whole operating template, so it is never a dropdown edit.
// The "Other" pipeline is the shared spine + a client-chosen headline KPI,
// never a borrowed niche pipeline pretending to fit.
import { Injectable, ForbiddenException } from "@nestjs/common";
import { withAgencyScope, withTenant, requireTenant } from "../tenancy/tenant.prisma";
import { assertNotPreviewMutation, getTenantContext } from "../tenancy/tenant-context";
import { actorFromContext, assertAllowed } from "../auth/policy";
import { AuditService } from "../audit/audit.service";
import type { Niche } from "@agency-os/shared";

@Injectable()
export class CrmService {
  constructor(private readonly audit: AuditService) {}

  async listLeads(tenantId: string | null) {
    const ctx = getTenantContext();
    if (tenantId) {
      requireTenant(tenantId);
      assertAllowed(actorFromContext(ctx), { module: "CRM", action: "VIEW", tenantId });
      return withTenant(tenantId, (tx) =>
        tx.lead.findMany({ where: { tenantId }, orderBy: { createdAt: "desc" } }));
    }
    if (ctx.role !== "SUPER_ADMIN" && ctx.role !== "ADMIN") {
      throw new ForbiddenException("Only Super Admin / Admin list cross-tenant leads.");
    }
    // Cross-tenant list is explicit agency scope (SA/Admin checked above;
    // Lead RLS also denies Client/Vendor in every scope).
    return withAgencyScope((tx) => tx.lead.findMany({ orderBy: { createdAt: "desc" } }));
  }

  /** Niche change: Super Admin only, with a reason, re-attribution note for
   *  historical rows (they KEEP the old niche label unless explicitly
   *  re-attributed), KPI re-lock with logged reason, audit entry (FIX-5). */
  async changeNiche(tenantId: string, businessUnitId: string, niche: Niche, reason: string) {
    const ctx = getTenantContext();
    if (ctx.role !== "SUPER_ADMIN") {
      throw new ForbiddenException("Changing a client's niche needs Super Admin approval.");
    }
    assertNotPreviewMutation();
    if (!reason?.trim()) throw new ForbiddenException("A niche change needs a logged reason.");
    requireTenant(tenantId);
    // SA niche write: agency scope (BusinessUnit update RLS is
    // agency-admin or tenant-AM; a tenant-scoped SA tx would be denied).
    // Run21 (F-371): audit inside the mutation tx (logInTx) — niche
    // change + audit commit or roll back together.
    return withAgencyScope(async (tx) => {
      const unit = await tx.businessUnit.update({
        where: { id: businessUnitId },
        data: { niche, pipelineLabel: "Recommendation — unvalidated template" },
      });
      await this.audit.logInTx(tx, "NICHE_CHANGED", {
        tenantId,
        targetType: "BusinessUnit",
        targetId: businessUnitId,
        detail: { newNiche: niche, reason, reattribution: "historical rows KEEP the old niche label unless explicitly re-attributed" },
      });
      return unit;
    });
  }
}
