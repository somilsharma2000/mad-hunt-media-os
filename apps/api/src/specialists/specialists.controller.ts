// apps/api/src/specialists/specialists.controller.ts
// Specialist dashboards + Super Admin member/power/preview/handoff routes.
// Every route declares its roles explicitly — no route is open by default
// (the global KeycloakGuard enforces auth; @Roles enforces the role).
// Dashboards: one per specialist (SEO, Designer, Shoot, Content, Ads,
// Website, Branding) + Account Manager. A specialist may only open their
// OWN dashboard: the route's type must match the caller's specialistType
// (Super Admin may open any dashboard ONLY via an active preview: the
// guard installs the target member as context from the
// x-preview-session-id header, read-only; the service re-validates).
import { Controller, Get, Post, Param, Body, ForbiddenException } from "@nestjs/common";
import { Roles } from "../auth/roles.decorator";
import { getTenantContext } from "../tenancy/tenant-context";
import { SpecialistsService } from "./specialists.service";
import type { ClientContactType, SpecialistType } from "@agency-os/shared";
import {
  CRAFT_BY_SLUG, CRAFT_PERSISTENCE, craftEntitiesFor, isDbSpecialistType,
  memberCraftTypes, type CraftType,
} from "../work/craft-registry";

// Run25-D (B-06/B-07): SUPPORT + FINANCE_OPS routes were missing — shared
// promised /specialists/support/dashboard while this map 403'd it, and
// Finance/Ops had no type/route at all. Slugs come from the craft registry
// so route and registry cannot drift.
const DASHBOARD_TYPES: Record<string, CraftType> = CRAFT_BY_SLUG;

@Controller()
export class SpecialistsController {
  constructor(private readonly service: SpecialistsService) {}

  /** Per-specialist dashboard. TEAM only (+ previewing Super Admin). */
  @Get("specialists/:type/dashboard")
  @Roles("TEAM", "SUPER_ADMIN")
  async dashboard(@Param("type") type: string) {
    const ctx = getTenantContext();
    const wanted = DASHBOARD_TYPES[type];
    if (!wanted) throw new ForbiddenException(`Unknown specialist dashboard "${type}".`);
    // Multi-hat (B-08): any held craft opens its dashboard, one login.
    const held = memberCraftTypes({
      specialistTypes: ctx.specialistTypes, specialistType: ctx.specialistType,
    });
    if (!ctx.isPreview && !held.includes(wanted)) {
      throw new ForbiddenException(`Your craft(s) are [${held.join(", ") || "unset"}] — this is the ${wanted} dashboard.`);
    }
    if (wanted === "FINANCE_OPS" || !isDbSpecialistType(wanted)) {
      // FINANCE_OPS: DB enum + member join landed R26-B, but no queue
      // service/UI wiring yet — no invented queue counts.
      return {
        dashboard: wanted,
        persistence: CRAFT_PERSISTENCE[wanted],
        entities: craftEntitiesFor(wanted).map((e) => ({
          kind: e.kind, requiredFields: e.requiredFields, persistence: e.persistence,
        })),
        note: "Finance/Ops craft + member-craft join in schema (R26-B); queue service/UI wiring pending coordinator. No counts invented.",
      };
    }
    return this.service.getSpecialistDashboard(wanted);
  }

  /** Account Manager dashboard. AM role only (+ previewing Super Admin). */
  @Get("specialists/am/dashboard")
  @Roles("ACCOUNT_MANAGER", "SUPER_ADMIN")
  async amDashboard() {
    // AM work is cross-specialist coordination: the AM dashboard lists the
    // AM's assigned clients' open handoffs + waiting approvals. Until the
    // AM assignment model lands (G-2), this returns the caller's handoffs
    // via the same filter with the AM's tenant scope. SPEC — see ARCHITECTURE.md §9.
    const ctx = getTenantContext();
    return { dashboard: "ACCOUNT_MANAGER", userId: ctx.userId, note: "AM handoff list — see ARCHITECTURE.md §9 (assignment model pending, G-2)." };
  }

  // --- Super Admin: member management -------------------------------------

  @Post("admin/members")
  @Roles("SUPER_ADMIN")
  async createMember(@Body() body: { email: string; displayName: string; role: "ADMIN" | "ACCOUNT_MANAGER" | "TEAM" | "CLIENT" | "VENDOR"; tenantId?: string | null; specialistType?: SpecialistType | null; contactType?: ClientContactType | null; reason: string }) {
    return this.service.createMember(body);
  }

  /** Link pending member -> provisioned Keycloak subject + activate (D-03).
   *  Provisioning/invite itself is external (live Keycloak); this is the
   *  atomic OS-side link. */
  @Post("admin/members/:id/link-identity")
  @Roles("SUPER_ADMIN")
  async linkIdentity(@Param("id") id: string, @Body() body: { keycloakSubject: string; reason: string }) {
    return this.service.linkMemberIdentity(id, body.keycloakSubject, body.reason);
  }

  @Post("admin/members/:id/role")
  @Roles("SUPER_ADMIN")
  async changeRole(@Param("id") id: string, @Body() body: { role: "ADMIN" | "ACCOUNT_MANAGER" | "TEAM" | "CLIENT" | "VENDOR"; tenantId?: string | null; contactType?: ClientContactType | null; reason: string }) {
    return this.service.changeMemberRole(id, body);
  }

  @Post("admin/members/:id/specialist")
  @Roles("SUPER_ADMIN")
  async assignSpecialist(@Param("id") id: string, @Body() body: { specialistType: SpecialistType; reason: string }) {
    return this.service.assignSpecialist(id, body.specialistType, body.reason);
  }

  @Post("admin/members/:id/suspend")
  @Roles("SUPER_ADMIN")
  async suspend(@Param("id") id: string, @Body() body: { reason: string }) {
    return this.service.suspendMember(id, body.reason);
  }

  @Post("admin/members/:id/reactivate")
  @Roles("SUPER_ADMIN")
  async reactivate(@Param("id") id: string, @Body() body: { reason: string }) {
    return this.service.reactivateMember(id, body.reason);
  }

  // --- Super Admin: powers page — RETIRED R28-B. Canonical routes are
  // GET/POST /admin/members/:id/power-grants (+ /:grantId/revoke) in
  // AuthController; these /powers aliases delegated to the same
  // PowerGrantsService and were a duplicate surface with no caller.
  // Service delegates remain for internal/test use; do not re-add HTTP.

  // --- Super Admin: preview-as-member -------------------------------------

  @Post("admin/preview")
  @Roles("SUPER_ADMIN")
  async startPreview(@Body() body: { targetUserId: string; minutes?: number }) {
    return this.service.startPreview(body.targetUserId, body.minutes);
  }

  @Post("admin/preview/:id/end")
  @Roles("SUPER_ADMIN")
  async endPreview(@Param("id") id: string) {
    return this.service.endPreview(id);
  }

  // --- Handoffs ------------------------------------------------------------

  @Post("handoffs")
  @Roles("TEAM", "ACCOUNT_MANAGER", "ADMIN", "SUPER_ADMIN")
  async createHandoff(@Body() body: { taskId: string; reviewerId: string; deadline: string }) {
    return this.service.createHandoff({ taskId: body.taskId, reviewerId: body.reviewerId, deadline: new Date(body.deadline) });
  }

  @Post("handoffs/:id/submit")
  @Roles("TEAM", "ACCOUNT_MANAGER", "ADMIN", "SUPER_ADMIN")
  async submitHandoff(@Param("id") id: string) {
    return this.service.submitHandoff(id);
  }

  @Post("handoffs/:id/decide")
  @Roles("TEAM", "ACCOUNT_MANAGER", "ADMIN", "SUPER_ADMIN")
  async decideHandoff(@Param("id") id: string, @Body() body: { decision: "APPROVE" | "REQUEST_CHANGES"; approvalId?: string | null; note?: string }) {
    return this.service.decideHandoff(id, body.decision, { approvalId: body.approvalId ?? null, note: body.note });
  }

  @Post("handoffs/:id/deliver")
  @Roles("TEAM", "ACCOUNT_MANAGER", "ADMIN", "SUPER_ADMIN")
  async deliverHandoff(@Param("id") id: string) {
    return this.service.deliverHandoff(id);
  }
}
