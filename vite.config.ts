import { defineConfig } from "vite-plus";

export default defineConfig({
  lint: {
    plugins: ["typescript", "unicorn", "oxc", "react"],
    jsPlugins: [
      "eslint-plugin-turbo",
      { name: "vite-plus", specifier: "vite-plus/oxlint-plugin" },
    ],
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
        // Copied from shadcn/ui.
        files: [
          "apps/desktop/src/components/data-table.tsx",
          "apps/desktop/src/components/ui/{carousel,sidebar}.tsx",
        ],
        rules: {
          "react/incompatible-library": "off",
          "react/purity": "off",
          "react/set-state-in-effect": "off",
        },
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
