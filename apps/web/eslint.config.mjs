import reactHooks from "eslint-plugin-react-hooks";
import nextPlugin from "@next/eslint-plugin-next";
import { baseConfig, globals } from "../../eslint.config.base.mjs";

export default [
  ...baseConfig,
  { ignores: ["next-env.d.ts"] },
  {
    files: ["**/*.{ts,tsx,mjs}"],
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
    plugins: { "@next/next": nextPlugin },
    settings: { next: { rootDir: "." } },
    rules: { ...nextPlugin.configs.recommended.rules },
  },
  { ...reactHooks.configs.flat.recommended, files: ["**/*.{ts,tsx}"] },
  {
    // Run26-C token drift ban (C-17): components use CSS variables /
    // lib/theme tokens, never raw hex. Palette lives in globals.css +
    // lib/theme.ts; layout/global-error are pre-CSS surfaces.
    files: ["src/components/**/*.{ts,tsx}", "src/app/page.tsx", "src/app/auth/**/*.tsx"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "Literal[value=/#[0-9a-fA-F]{6}\b/]",
          message: "Raw hex colour — use a CSS variable token (globals.css) or lib/theme.",
        },
        {
          selector: "TemplateElement[value.raw=/#[0-9a-fA-F]{6}\b/]",
          message: "Raw hex colour — use a CSS variable token (globals.css) or lib/theme.",
        },
      ],
    },
  },
];
