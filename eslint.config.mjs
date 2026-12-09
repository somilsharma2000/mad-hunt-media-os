// Root config: lints scripts/ + root config files only. Package code is
// linted by each package's own eslint.config.mjs via `turbo run lint`
// (root `pnpm lint` runs both). Running bare `eslint .` at root does
// NOT lint apps/packages.
import { baseConfig, globals } from "./eslint.config.base.mjs";

export default [
  ...baseConfig,
  { ignores: ["apps/**", "packages/**", ".port-markers/**"] },
  {
    files: ["scripts/**/*.{mjs,cjs}", "*.mjs"],
    languageOptions: { globals: globals.node },
  },
];
