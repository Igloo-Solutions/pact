import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
    test: {
        environment: "node",
        include: ["src/**/*.test.ts"],
        // Integration files share one database and some rehearse schema migrations.
        // Keep those files sequential; explicit concurrency tests still run together.
        fileParallelism: !process.env.PACT_TEST_DATABASE_URL,
    },
    resolve: {
        alias: {
            "@": path.resolve(import.meta.dirname, "./src"),
        },
    },
});
