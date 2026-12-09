import { baseConfig, globals } from "../../eslint.config.base.mjs";

export default [
  ...baseConfig,
  // index.js/index.d.ts are the committed generated-client shim, not source.
  { ignores: ["index.js", "index.d.ts"] },
  { files: ["**/*.ts"], languageOptions: { globals: globals.node } },
];
