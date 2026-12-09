// apps/api/src/auth/roles.decorator.ts
// Role metadata for controllers. A route with NO @Roles() is DENY-BY-DEFAULT:
// the guard rejects unauthenticated AND role-less access. Every route must
// declare its roles explicitly — there is no "open by default" route except
// the health check and the webhook receivers (which verify signatures instead).
import { SetMetadata } from "@nestjs/common";
import type { Role } from "@agency-os/shared";

export const ROLES_KEY = "agency-os:roles";
export const Roles = (...roles: Role[]) => SetMetadata(ROLES_KEY, roles);

/** Marks a route as public (health check only). Webhook receivers are NOT
 *  public in this sense — they verify HMAC signatures; see webhooks/. */
export const PUBLIC_KEY = "agency-os:public";
export const Public = () => SetMetadata(PUBLIC_KEY, true);
