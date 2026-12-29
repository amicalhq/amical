import { defineConfig } from "vite-plus";

export default defineConfig({
  // The pre-commit hook. In this order: lint reads the formatted file.
  staged: {
    "*.{ts,tsx,md,json,mjs,mts,css,mdx}": [
      "vp fmt --no-error-on-unmatched-pattern",
      "vp lint --no-error-on-unmatched-pattern",
    ],
  },
  fmt: {
    printWidth: 80,
    sortPackageJson: false,
    ignorePatterns: [
      // Keeps past plans and research as they were written.
      "docs/**",
      // Git submodules.
      "packages/llama-wrapper/llama.cpp/**",
      "packages/whisper-wrapper/whisper.cpp/**",
      // Copied from shadcn/ui: other formatting makes each update harder.
      "apps/desktop/src/components/ui/**",
      "apps/www/components/ui/**",
      // Copied byte for byte from the backend repo.
      "packages/api-contracts/src/**",
      "packages/dictation-common-utils/src/**",
      "packages/note-doc/src/**",
      "packages/prompts/src/ask/**",
      "packages/prompts/src/formatting/**",
      // Libraries and licenses of others.
      "packages/native-helpers/audio-capture/Vendor/**",
      // Written by a generator.
      "apps/desktop/src/**/gen/**",
      "apps/desktop/src/db/migrations/**",
      "**/routeTree.gen.ts",
    ],
  },
  lint: {
    plugins: ["typescript", "unicorn", "oxc", "react"],
    jsPlugins: [
      "eslint-plugin-turbo",
      "@shadcn/lint",
      { name: "vite-plus", specifier: "vite-plus/oxlint-plugin" },
    ],
    settings: { shadcn: { ui: "@/components/ui" } },
    categories: { correctness: "error" },
    ignorePatterns: [
      // Keeps the scripts of past research as they were run.
      "docs/**",
      // Not in the workspace.
      "apps/www/**",
      // Git submodules.
      "packages/llama-wrapper/llama.cpp/**",
      "packages/whisper-wrapper/whisper.cpp/**",
    ],
    // Each rule is an error or off. There are no warnings.
    rules: {
      // Cannot follow `this` in the generators of `Effect.gen({ self: this }, …)`.
      "eslint/no-unused-private-class-members": "off",
      // A loop that changes the collection needs the copy that it makes with a spread.
      "unicorn/no-useless-spread": "off",
      // Not in the `correctness` category.
      "react/rules-of-hooks": "error",
      // Tests import from `vite-plus/test`, not from `vitest`.
      "vite-plus/prefer-vite-plus-imports": "error",
      // Vite and Vitest set the allowed names.
      "turbo/no-undeclared-env-vars": [
        "error",
        { allowList: ["^DEV$", "^VITEST$"] },
      ],
    },
    overrides: [
      {
        // UI code takes its colors and sizes from the theme file of the app.
        // `scanAllStrings` also reads class names in lookup tables.
        files: ["apps/desktop/src/{components,renderer}/**"],
        rules: {
          "shadcn/no-raw-colors": ["error", { scanAllStrings: true }],
          "shadcn/no-arbitrary-values": [
            "error",
            { allow: ["layout"], scanAllStrings: true },
          ],
          "shadcn/no-restyle": ["error", { allow: ["layout"] }],
          "shadcn/no-inline-styles": "error",
          "shadcn/no-unknown-classes": "error",
          "shadcn/require-static-classes": "error",
        },
      },
      {
        // The place where styles belong.
        files: ["**/components/ui/**"],
        rules: {
          "shadcn/no-restyle": "off",
          "shadcn/no-arbitrary-values": "off",
        },
      },
      {
        // Copied from shadcn/ui: a random width for the loading state.
        files: ["apps/desktop/src/components/ui/sidebar.tsx"],
        rules: { "react/purity": "off" },
      },
      {
        files: ["apps/desktop/tests/**"],
        rules: {
          // The types of `React.createElement` need a required `children` in the props.
          "react/no-children-prop": "off",
          // Fakes of hooks from other packages.
          "react/exhaustive-deps": "off",
        },
      },
      {
        // Copied byte for byte from the backend repo. The rule misreads the Thai range in a regex.
        files: ["packages/dictation-common-utils/**"],
        rules: {
          "eslint/no-misleading-character-class": "off",
          "vite-plus/prefer-vite-plus-imports": "off",
        },
      },
    ],
  },
});
