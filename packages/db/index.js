// @agency-os/db entry point: re-export the generated Prisma client.
// Prisma 7 requires a driver adapter at construction time, e.g.
//   const { PrismaClient } = require("@agency-os/db");
//   const { PrismaPg } = require("@prisma/adapter-pg");
//   const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
// @prisma/adapter-pg + pg ARE dependencies of apps/api (not of this
// package), and the client is constructed there
// (apps/api/src/tenancy/tenant.prisma.ts). `new PrismaClient()`
// with no adapter throws in Prisma 7 — verified Run 16.
module.exports = require("@prisma/client");
