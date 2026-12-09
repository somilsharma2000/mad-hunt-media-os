// Run 16 Worker D — LOCAL-ONLY Nest launcher shim (not production code).
//
// Why this exists: the committed apps/api/dist cannot boot as-is on this
// machine, for two packaging reasons outside Worker D file ownership:
//   1. dist/tenancy/tenant.prisma.js requires "./prisma-client.stub.ts"
//      (the tsconfig paths mapping for @agency-os/db leaked the .ts
//      extension into emitted JS) -> MODULE_NOT_FOUND.
//   2. @agency-os/shared package.json exports only an "import" entry, so
//      the CommonJS API dist cannot require it ->
//      ERR_PACKAGE_PATH_NOT_EXPORTED.
// This launcher patches module resolution for exactly those two cases and
// then loads the real dist/main.js unchanged. It proves the real Nest app
// + global Keycloak guard behaviour locally; it does NOT fix packaging,
// and the DB/auth workers' real fix must make this shim unnecessary.
// Delete once `node apps/api/dist/main.js` boots unaided.
const path = require("node:path");
const Module = require("node:module");

const repoRoot = path.resolve(__dirname, "..");
const origResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...args) {
  if (request === "@agency-os/shared") {
    return path.join(repoRoot, "packages", "shared", "dist", "index.js");
  }
  if (request.endsWith(".ts")) request = request.slice(0, -3) + ".js";
  return origResolve.call(this, request, ...args);
};

require(path.join(repoRoot, "apps", "api", "dist", "main.js"));
