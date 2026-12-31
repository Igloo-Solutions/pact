import js from "@eslint/js";
import tseslint from "typescript-eslint";
import globals from "globals";

export default tseslint.config(
    { ignores: [".next/**", ".scratch/**", "node_modules/**", "coverage/**", "test-results/**", "playwright-report/**"] },
    js.configs.recommended,
    ...tseslint.configs.recommended,
    {
        languageOptions: { globals: { ...globals.node, ...globals.browser } },
        rules: {
            // Existing dynamic SQL boundaries use explicit any. Typecheck
            // remains separate; lint focuses on executable correctness.
            "@typescript-eslint/no-explicit-any": "off",
            "@typescript-eslint/no-unused-expressions": ["error", { allowShortCircuit: true, allowTernary: true }],
            "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrors: "none", ignoreRestSiblings: true }],
        },
    },
);
