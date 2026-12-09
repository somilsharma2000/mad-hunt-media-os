// apps/api/src/auth/tenant-context.interceptor.ts
// Run17 Track B — REAL BUG FIX. KeycloakGuard installs the tenant context
// with AsyncLocalStorage.enterWith() and also stashes it on
// req.tenantContext. enterWith alone does NOT survive to the handler
// under Nest+Fastify: the guard and the handler run in different async
// branches, so getTenantContext() in every controller/service threw
// "no tenant context" (500) for every authenticated request — proven by
// test/run17-auth-http.spec.ts, the first end-to-end HTTP auth test.
// This interceptor runs after guards and before the handler, reads the
// guard-installed req.tenantContext, and executes the handler inside
// tenantContextStorage.run(ctx, ...), which is the ALS contract that
// actually propagates through the handler's awaits.
// Public routes (health, back-channel logout) have no tenantContext and
// pass through untouched — they must not gain a context here.
import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from "@nestjs/common";
import { Observable } from "rxjs";
import {
  tenantContextStorage,
  type TenantContext,
} from "../tenancy/tenant-context";

@Injectable()
export class TenantContextInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest() as {
      tenantContext?: TenantContext;
    };
    const ctx = req?.tenantContext;
    if (!ctx) return next.handle();
    return new Observable((subscriber) =>
      tenantContextStorage.run(ctx, () => next.handle().subscribe(subscriber)),
    );
  }
}
