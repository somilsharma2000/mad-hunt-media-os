import { baseConfig, globals } from "../../eslint.config.base.mjs";

export default [
  ...baseConfig,
  { files: ["**/*.ts"], languageOptions: { globals: globals.node } },
];
