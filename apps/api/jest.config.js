module.exports = {
  rootDir: ".",
  testEnvironment: "node",
  testMatch: ["<rootDir>/test/**/*.spec.ts"],
  transform: {
    "^.+\\.ts$": ["ts-jest", { tsconfig: "tsconfig.test.json" }],
    // jose 6 is ESM-only; transpile its JS to CJS for Jest's CJS runtime
    // (Run16 auth tests import the real jose — no mock). Production Node
    // >=22.12 loads it via require(esm)/import natively.
    "^.+\\.m?js$": ["ts-jest", {
      tsconfig: { module: "commonjs", target: "ES2022", allowJs: true, esModuleInterop: true },
      diagnostics: false,
    }],
  },
  // path-to-regexp 9 (via @fastify/middie) is also ESM-only; without this
  // any spec importing @nestjs/platform-fastify dies in Jest's CJS runtime
  // (Run17 auth HTTP proof). Same transpile-to-CJS treatment as jose.
  transformIgnorePatterns: ["/node_modules/(?!\\.pnpm/(jose@|path-to-regexp@)|jose/|path-to-regexp/)"],
  // R25-G coverage floor; R26-E ratchet review: collect from ALL of src
  // (default Jest only counts imported files, inflating %). Measured
  // 2026-12-09 all-src: stmts 73.91 / branch 70.20 / funcs 69.07 /
  // lines 79.28 (351 pass, 23 gated skipped). Floor ~2pts below as a
  // regression ratchet; raise as coverage rises, never lower to force
  // a pass. Enforced when --coverage is passed — CI test job now does.
  collectCoverageFrom: ["src/**/*.ts"],
  coverageThreshold: {
    global: { statements: 72, branches: 68, functions: 67, lines: 77 },
  },
  moduleNameMapper: {
    "^@agency-os/shared$": "<rootDir>/../../packages/shared/src/index.ts",
    // @agency-os/db resolves to the real generated client (Run16 B2);
    // tenant.prisma constructs it lazily, so unit tests need no DB.
  },
};
