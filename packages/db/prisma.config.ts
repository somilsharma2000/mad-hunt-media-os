// Prisma 7 config: Migrate connection URL lives here, not in schema.prisma.
// Migrate must use a DIRECT (non-pooled) connection: session-level advisory
// locks and DDL do not survive transaction-mode pooling (PgBouncer).
// Runtime PrismaClient construction needs a driver adapter
// (@prisma/adapter-pg) — that wiring is owned by the API worker; this file
// only configures the CLI (validate/format/migrate/generate).
import { defineConfig } from "prisma/config";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
  },
  datasource: {
    url:
      process.env.DIRECT_URL ??
      process.env.DATABASE_URL ??
      // Placeholder so `prisma validate/format/generate` work with no env;
      // any command that actually connects will fail against this host.
      "postgresql://agency_app:placeholder@localhost:5432/agency_os",
    // Only for `migrate diff --from-migrations` / `migrate dev` shadow DB.
    // Must point at a throwaway database Prisma may drop/recreate.
    shadowDatabaseUrl: process.env.SHADOW_DATABASE_URL,
  },
});
